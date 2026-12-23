/**
 * LZU F308 课题组科研数据中心 v2.4
 * 核心模块 1：强制中文实名门禁、WebCrypto AES-256-GCM 加解密、GitHub API 乐观锁双轨同步与 IndexedDB 防丢容灾
 */
(function (global) {
  "use strict";

  const OPERATOR_STORAGE_KEY = "LZU_F308_OPERATOR_V2";
  const GH_CONFIG_STORAGE_KEY = "LZU_F308_GH_CONFIG_V2";
  const PASS_SESSION_KEY = "LZU_F308_SESSION_PASS_V2";
  const IDB_NAME = "LzuF308PortalCacheDB";
  const IDB_STORE = "encryptedSnapshots";

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function bytesToBase64(bytes) {
    let bin = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    return bytesToBase64(bytes);
  }

  function base64ToUtf8(b64) {
    const clean = b64.replace(/\s+/g, "");
    const bytes = base64ToBytes(clean);
    return new TextDecoder("utf-8").decode(bytes);
  }

  function formatTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    return (
      date.getFullYear() +
      "-" +
      pad(date.getMonth() + 1) +
      "-" +
      pad(date.getDate()) +
      " " +
      pad(date.getHours()) +
      ":" +
      pad(date.getMinutes()) +
      ":" +
      pad(date.getSeconds())
    );
  }

  class F308CryptoSync {
    constructor() {
      this.defaultGitHubConfig = {
        owner: "Huo-yihan",
        repo: "lzuF308lab-datasets",
        branch: "main",
        filePath: "data/datasets.enc.json",
        token: ""
      };
    }

    /* ==================== 1. 强制中文实名门禁 ==================== */
    validateAndSaveOperator(name, roleGrade, rememberDays = 14) {
      const cleanName = (name || "").trim();
      const cnNameRegex = /^[\u4e00-\u9fa5]{2,5}(?:·[\u4e00-\u9fa5]{2,5})?$/;
      if (!cnNameRegex.test(cleanName)) {
        throw new Error("实名校验未通过：请填写真实的 2–5 位中文姓名（系统已拦截纯数字、英文缩写或测试字符）。");
      }
      const forbiddenNames = ["测试", "管理员", "匿名", "姓名", "用户", "课题组", "未知"];
      if (forbiddenNames.includes(cleanName)) {
        throw new Error("实名校验未通过：请填写个人真实姓名，勿使用通用代称。");
      }
      if (!roleGrade || !roleGrade.trim()) {
        throw new Error("请选择您在课题组的年级或身份组别。");
      }

      const payload = {
        name: cleanName,
        roleGrade: roleGrade.trim(),
        remembered: rememberDays > 0,
        boundAt: Date.now(),
        expiresAt: rememberDays > 0 ? Date.now() + rememberDays * 86400 * 1000 : Date.now() + 12 * 3600 * 1000
      };

      if (rememberDays > 0) {
        localStorage.setItem(OPERATOR_STORAGE_KEY, JSON.stringify(payload));
      } else {
        localStorage.removeItem(OPERATOR_STORAGE_KEY);
      }
      sessionStorage.setItem(OPERATOR_STORAGE_KEY, JSON.stringify(payload));
      return payload;
    }

    getSavedOperator() {
      const rawSession = sessionStorage.getItem(OPERATOR_STORAGE_KEY);
      const rawLocal = localStorage.getItem(OPERATOR_STORAGE_KEY);
      const raw = rawSession || rawLocal;
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.name || Date.now() > parsed.expiresAt) {
          localStorage.removeItem(OPERATOR_STORAGE_KEY);
          sessionStorage.removeItem(OPERATOR_STORAGE_KEY);
          return null;
        }
        return parsed;
      } catch (e) {
        return null;
      }
    }

    clearOperatorSession() {
      localStorage.removeItem(OPERATOR_STORAGE_KEY);
      sessionStorage.removeItem(OPERATOR_STORAGE_KEY);
      sessionStorage.removeItem(PASS_SESSION_KEY);
    }

    saveSessionPassphrase(pass) {
      sessionStorage.setItem(PASS_SESSION_KEY, pass);
    }

    getSessionPassphrase() {
      return sessionStorage.getItem(PASS_SESSION_KEY) || "";
    }

    /* ==================== 2. GitHub 协作直连配置 ==================== */
    getGitHubConfig() {
      try {
        const raw = localStorage.getItem(GH_CONFIG_STORAGE_KEY);
        if (!raw) return { ...this.defaultGitHubConfig };
        const parsed = JSON.parse(raw);
        return {
          owner: (parsed.owner || this.defaultGitHubConfig.owner).trim(),
          repo: (parsed.repo || this.defaultGitHubConfig.repo).trim(),
          branch: (parsed.branch || this.defaultGitHubConfig.branch).trim(),
          filePath: (parsed.filePath || this.defaultGitHubConfig.filePath).trim(),
          token: (parsed.token || "").trim()
        };
      } catch (e) {
        return { ...this.defaultGitHubConfig };
      }
    }

    saveGitHubConfig(cfg) {
      const clean = {
        owner: (cfg.owner || this.defaultGitHubConfig.owner).trim(),
        repo: (cfg.repo || this.defaultGitHubConfig.repo).trim(),
        branch: (cfg.branch || this.defaultGitHubConfig.branch).trim(),
        filePath: (cfg.filePath || this.defaultGitHubConfig.filePath).trim(),
        token: (cfg.token || "").trim()
      };
      localStorage.setItem(GH_CONFIG_STORAGE_KEY, JSON.stringify(clean));
      return clean;
    }

    /* ==================== 3. AES-256-GCM 端到端加解密 ==================== */
    async deriveAesKey(passphrase, saltBytes, iterations = 120000) {
      if (!global.crypto || !global.crypto.subtle) {
        throw new Error("当前浏览器环境未启用 WebCrypto 安全上下文（请使用 HTTPS 链接或 localhost 打开）。");
      }
      const enc = new TextEncoder();
      const baseKey = await global.crypto.subtle.importKey(
        "raw",
        enc.encode(passphrase),
        "PBKDF2",
        false,
        ["deriveKey"]
      );
      return global.crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: saltBytes,
          iterations: iterations,
          hash: "SHA-256"
        },
        baseKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
    }

    async decryptEnvelope(envelope, passphrase) {
      if (!envelope || !envelope.ciphertext || !envelope.kdf || !envelope.cipher) {
        throw new Error("数据包结构无效或已损坏（缺少加密元数据头）。");
      }
      const saltBytes = base64ToBytes(envelope.kdf.salt);
      const ivBytes = base64ToBytes(envelope.cipher.iv);
      const cipherBytes = base64ToBytes(envelope.ciphertext);
      const iterations = Number(envelope.kdf.iterations) || 120000;

      const key = await this.deriveAesKey(passphrase, saltBytes, iterations);
      try {
        const plainBuf = await global.crypto.subtle.decrypt(
          { name: "AES-GCM", iv: ivBytes },
          key,
          cipherBytes
        );
        const jsonText = new TextDecoder("utf-8").decode(plainBuf);
        const plainDb = JSON.parse(jsonText);
        return {
          version: Number(plainDb.version || envelope.version || 1),
          updatedAt: plainDb.updatedAt || envelope.updatedAt || "",
          updatedBy: plainDb.updatedBy || envelope.updatedBy || "",
          datasets: Array.isArray(plainDb.datasets) ? plainDb.datasets : [],
          auditLogs: Array.isArray(plainDb.auditLogs) ? plainDb.auditLogs : []
        };
      } catch (err) {
        throw new Error("访问口令错误，AES-256-GCM 认证标签校验失败！请核对课题组口令后重试。");
      }
    }

    async encryptDatabase(plainDb, passphrase) {
      const saltBytes = global.crypto.getRandomValues(new Uint8Array(16));
      const ivBytes = global.crypto.getRandomValues(new Uint8Array(12));
      const iterations = 120000;
      const key = await this.deriveAesKey(passphrase, saltBytes, iterations);

      const cleanPayload = {
        version: Number(plainDb.version) || 1,
        updatedAt: plainDb.updatedAt || formatTimestamp(),
        updatedBy: plainDb.updatedBy || "未知维护人",
        datasets: plainDb.datasets || [],
        auditLogs: (plainDb.auditLogs || []).slice(0, 500)
      };

      const encoded = new TextEncoder().encode(JSON.stringify(cleanPayload));
      const cipherBuf = await global.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: ivBytes },
        key,
        encoded
      );

      return {
        schema: "LZU_F308_ENC_DB_V2",
        version: cleanPayload.version,
        updatedAt: cleanPayload.updatedAt,
        updatedBy: "管理员",
        recordCount: cleanPayload.datasets.length,
        kdf: {
          name: "PBKDF2",
          hash: "SHA-256",
          iterations: iterations,
          salt: bytesToBase64(saltBytes)
        },
        cipher: {
          name: "AES-GCM",
          length: 256,
          iv: bytesToBase64(ivBytes)
        },
        ciphertext: bytesToBase64(new Uint8Array(cipherBuf))
      };
    }

    /* ==================== 4. IndexedDB 本地双轨快照（防刷新回退 & 未绑令牌草稿保护） ==================== */
    openCacheDb() {
      return new Promise((resolve, reject) => {
        if (!global.indexedDB) return reject(new Error("IndexedDB unavailable"));
        const req = global.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async saveOfflineSnapshot(envelope, sha = "", publicCatalog = null, pendingPush = false) {
      try {
        const prev = await this.loadOfflineSnapshot();
        const db = await this.openCacheDb();
        return new Promise((resolve) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).put({
            id: "LATEST_ENVELOPE",
            savedAt: formatTimestamp(),
            savedAtMs: Date.now(),
            sha: sha,
            envelope: envelope,
            publicCatalog: publicCatalog || (prev && prev.publicCatalog) || null,
            pendingPush: Boolean(pendingPush)
          });
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        });
      } catch (e) {
        return false;
      }
    }

    async loadOfflineSnapshot() {
      try {
        const db = await this.openCacheDb();
        return new Promise((resolve) => {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).get("LATEST_ENVELOPE");
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        });
      } catch (e) {
        return null;
      }
    }

    async clearOfflineSnapshot() {
      try {
        const db = await this.openCacheDb();
        return new Promise((resolve) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).delete("LATEST_ENVELOPE");
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        });
      } catch (e) {
        return false;
      }
    }

    /* ==================== 4.5 脱敏公开目录生成与双通道+本地高版本防回退拉取 ==================== */
    buildSanitizedPublicCatalog(plainDb) {
      const publicDatasets = (plainDb.datasets || [])
        .filter((d) => d.accessLevel === "PUBLIC")
        .map((d) => {
          const copy = { ...d };
          delete copy.updatedBy;
          delete copy.curator;
          return copy;
        });
      return {
        schema: "LZU_F308_PUBLIC_DB_V2.4",
        version: Number(plainDb.version) || 4,
        updatedAt: plainDb.updatedAt || formatTimestamp(),
        recordCount: publicDatasets.length,
        datasets: publicDatasets
      };
    }

    async fetchLatestPublicCatalog({ ignoreLocalDraft = false } = {}) {
      const gh = this.getGitHubConfig();
      const publicPath = "data/public.json";
      let staticPub = null;
      let apiPub = null;

      const staticTask = (async () => {
        try {
          const res = await fetch(`./${publicPath}?t=${Date.now()}`, { cache: "no-store" });
          if (!res.ok) return;
          const data = await res.json();
          if (data && Array.isArray(data.datasets)) {
            staticPub = { catalog: data, source: "STATIC_ORIGIN" };
          }
        } catch (e) {}
      })();

      const apiTask = (async () => {
        if (!gh.owner || !gh.repo) return;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), gh.token ? 8000 : 4000);
          const headers = { Accept: "application/vnd.github+json" };
          if (gh.token) headers["Authorization"] = `Bearer ${gh.token}`;
          const url = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${publicPath}?ref=${encodeURIComponent(gh.branch)}&_t=${Date.now()}`;
          const res = await fetch(url, { headers, cache: "no-store", signal: controller.signal });
          clearTimeout(timer);
          if (!res.ok) return;
          const meta = await res.json();
          if (meta && meta.content) {
            const parsed = JSON.parse(base64ToUtf8(meta.content));
            if (parsed && Array.isArray(parsed.datasets)) {
              apiPub = { catalog: parsed, source: "GITHUB_API" };
            }
          }
        } catch (e) {}
      })();

      await Promise.all([staticTask, apiTask]);
      let remoteChosen = null;
      if (apiPub && staticPub) {
        remoteChosen = Number(apiPub.catalog.version || 0) >= Number(staticPub.catalog.version || 0) ? apiPub : staticPub;
      } else {
        remoteChosen = apiPub || staticPub;
      }

      if (!ignoreLocalDraft) {
        const cached = await this.loadOfflineSnapshot();
        if (cached && cached.publicCatalog && Array.isArray(cached.publicCatalog.datasets)) {
          const localVer = Number(cached.publicCatalog.version || 0);
          const remoteVer = remoteChosen ? Number(remoteChosen.catalog.version || 0) : -1;
          // 无论是否已绑 Token，只要本机刚保存/刚推送的版本高于 CDN 尚未刷新的旧版，优先展示本机最新版防止刷新回退！
          if (localVer > remoteVer) {
            return {
              catalog: cached.publicCatalog,
              source: cached.pendingPush ? "LOCAL_UNSYNCED_DRAFT" : "LOCAL_RECENT_SYNC",
              pendingPush: Boolean(cached.pendingPush)
            };
          }
        }
      }

      if (remoteChosen) return remoteChosen;

      const fallbackCached = await this.loadOfflineSnapshot();
      if (fallbackCached && fallbackCached.publicCatalog) {
        return {
          catalog: fallbackCached.publicCatalog,
          source: "OFFLINE_SNAPSHOT",
          pendingPush: Boolean(fallbackCached.pendingPush)
        };
      }
      throw new Error("无法加载公开数据集目录 data/public.json");
    }

    /* ==================== 5. 双通道防缓存拉取最新版加密数据包 ==================== */
    async fetchLatestEnvelope({ ignoreLocalDraft = false } = {}) {
      const gh = this.getGitHubConfig();
      let staticResult = null;
      let apiResult = null;

      const staticPromise = (async () => {
        try {
          const bustUrl = `./${gh.filePath}?t=${Date.now()}`;
          const res = await fetch(bustUrl, { cache: "no-store" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const env = await res.json();
          if (env && env.ciphertext) {
            staticResult = { envelope: env, sha: "", source: "STATIC_ORIGIN", pendingPush: false };
          }
        } catch (e) {}
      })();

      const apiPromise = (async () => {
        if (!gh.owner || !gh.repo) return;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), gh.token ? 8000 : 4000);
          const headers = { Accept: "application/vnd.github+json" };
          if (gh.token) headers["Authorization"] = `Bearer ${gh.token}`;
          const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${gh.filePath}?ref=${encodeURIComponent(gh.branch)}&_t=${Date.now()}`;
          const res = await fetch(apiUrl, {
            headers,
            cache: "no-store",
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!res.ok) return;
          const meta = await res.json();
          if (meta && meta.content) {
            const rawJson = base64ToUtf8(meta.content);
            const env = JSON.parse(rawJson);
            if (env && env.ciphertext) {
              apiResult = { envelope: env, sha: meta.sha || "", source: "GITHUB_API", pendingPush: false };
            }
          }
        } catch (e) {}
      })();

      await Promise.all([staticPromise, apiPromise]);

      let chosen = null;
      if (apiResult && staticResult) {
        chosen =
          Number(apiResult.envelope.version || 0) >= Number(staticResult.envelope.version || 0)
            ? apiResult
            : staticResult;
      } else {
        chosen = apiResult || staticResult;
      }

      if (chosen) {
        if (!ignoreLocalDraft) {
          const cached = await this.loadOfflineSnapshot();
          if (
            cached &&
            cached.envelope &&
            Number(cached.envelope.version || 0) > Number(chosen.envelope.version || 0)
          ) {
            // 严禁将远端旧版（如 GitHub Pages 30-90 秒 CDN 构建窗口内的旧版或未绑 Token 时的远端基线）覆盖本机更高版本！
            return {
              envelope: cached.envelope,
              sha: cached.sha || chosen.sha || "",
              source: cached.pendingPush ? "LOCAL_UNSYNCED_DRAFT" : "LOCAL_RECENT_SYNC",
              pendingPush: Boolean(cached.pendingPush)
            };
          }
        }
        await this.saveOfflineSnapshot(chosen.envelope, chosen.sha, null, false);
        return chosen;
      }

      const offline = await this.loadOfflineSnapshot();
      if (offline && offline.envelope) {
        return {
          envelope: offline.envelope,
          sha: offline.sha || "",
          source: offline.pendingPush ? "LOCAL_UNSYNCED_DRAFT" : "OFFLINE_SNAPSHOT",
          pendingPush: Boolean(offline.pendingPush),
          savedAt: offline.savedAt
        };
      }

      throw new Error(
        "无法加载加密数据包 data/datasets.enc.json。若您在本地电脑测试，请通过本地服务器（如 python -m http.server 8080）或部署至 GitHub Pages 后访问。"
      );
    }

    /* ==================== 6. GitHub API 免上传双轨直推 + SHA 乐观锁自动合并 ==================== */
    async testGitHubConnection(customCfg = null) {
      const gh = customCfg || this.getGitHubConfig();
      if (!gh.token) throw new Error("请先填写 GitHub Fine-grained Personal Access Token。");
      const url = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`;
      const res = await fetch(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${gh.token}`
        },
        cache: "no-store"
      });
      if (!res.ok) {
        throw new Error(`仓库连接失败 (HTTP ${res.status})：请检查仓库名称 ${gh.owner}/${gh.repo} 或 Token 是否有效。`);
      }
      const info = await res.json();
      const canPush = info.permissions ? info.permissions.push : true;
      if (!canPush) {
        throw new Error("当前 Token 对该仓库仅有只读权限，请在生成 Token 时将 Contents 设为 Read and write，或确认已被加为仓库 Collaborator。");
      }
      return {
        fullName: info.full_name,
        defaultBranch: info.default_branch
      };
    }

    async _pushPublicCatalogWithRetry(gh, nextPublicCatalog, nextVersion) {
      const pubApiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/data/public.json`;
      const pubFormatted = JSON.stringify(nextPublicCatalog, null, 2) + "\n";

      for (let attempt = 0; attempt < 2; attempt++) {
        const pubGet = await fetch(`${pubApiUrl}?ref=${encodeURIComponent(gh.branch)}&_t=${Date.now()}`, {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${gh.token}`
          },
          cache: "no-store"
        });
        let pubSha = "";
        if (pubGet.ok) {
          const pubMeta = await pubGet.json();
          pubSha = pubMeta.sha || "";
        }
        const pubPutBody = {
          message: `chore(public): sync sanitized public catalog v${nextVersion} (${nextPublicCatalog.recordCount} public items)`,
          content: utf8ToBase64(pubFormatted),
          branch: gh.branch
        };
        if (pubSha) pubPutBody.sha = pubSha;

        const pubPutRes = await fetch(pubApiUrl, {
          method: "PUT",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${gh.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(pubPutBody)
        });
        if (pubPutRes.ok) return true;
        if (pubPutRes.status === 409 && attempt === 0) continue;
        const errData = await pubPutRes.json().catch(() => ({}));
        throw new Error(`加密包已更新，但公开目录 data/public.json 同步异常 (HTTP ${pubPutRes.status}: ${errData.message || ""})`);
      }
      return false;
    }

    async commitAndSync({
      mutator,
      passphrase,
      decryptPassphrase = null,
      fallbackPlainDb
    }) {
      const operator = this.getSavedOperator();
      if (!operator) {
        throw new Error("未检测到实名操作人会话，请先完成实名身份登记。");
      }
      const gh = this.getGitHubConfig();
      const oldPass = decryptPassphrase || passphrase;
      const nowStr = formatTimestamp();

      // 模式 A：未配置 GitHub Token -> 加密写入本机 IndexedDB 防刷新丢失（标记 pendingPush=true）并导出文件
      if (!gh.token) {
        const applied = mutator(
          JSON.parse(JSON.stringify(fallbackPlainDb.datasets)),
          JSON.parse(JSON.stringify(fallbackPlainDb.auditLogs))
        );
        const nextVersion = Number(fallbackPlainDb.version || 1) + 1;
        const auditRecord = {
          id: "LOG-" + Date.now().toString(36).toUpperCase(),
          timestamp: nowStr,
          operator: operator.name,
          roleGrade: operator.roleGrade,
          ...applied.auditEntry
        };
        const nextPlainDb = {
          version: nextVersion,
          updatedAt: nowStr,
          updatedBy: `${operator.name} (${operator.roleGrade})`,
          datasets: applied.datasets,
          auditLogs: [auditRecord, ...(fallbackPlainDb.auditLogs || [])]
        };
        const nextEnvelope = await this.encryptDatabase(nextPlainDb, passphrase);
        const nextPublicCatalog = this.buildSanitizedPublicCatalog(nextPlainDb);
        await this.saveOfflineSnapshot(nextEnvelope, "", nextPublicCatalog, true);
        return {
          mode: "LOCAL_ONLY",
          plainDb: nextPlainDb,
          envelope: nextEnvelope,
          publicCatalog: nextPublicCatalog,
          pendingPush: true,
          mergedRemote: false
        };
      }

      // 模式 B：已配置 GitHub Token -> 拉取远端最新 SHA，带防旧缓存倒退保护 + 409 自动重试
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${gh.filePath}`;

      for (let attempt = 0; attempt < 2; attempt++) {
        const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(gh.branch)}&_t=${Date.now()}`, {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${gh.token}`
          },
          cache: "no-store"
        });

        let remoteSha = "";
        let basePlainDb = fallbackPlainDb;
        let mergedRemote = false;

        if (getRes.ok) {
          const remoteMeta = await getRes.json();
          remoteSha = remoteMeta.sha;
          const remoteEnv = JSON.parse(base64ToUtf8(remoteMeta.content));
          const remoteVer = Number(remoteEnv.version || 0);
          const localVer = Number(fallbackPlainDb.version || 0);
          if (remoteVer > localVer) {
            // 远端已有同门提交了更高版本：自动解密远端最新版并在其之上重放本次修改
            basePlainDb = await this.decryptEnvelope(remoteEnv, oldPass);
            mergedRemote = true;
          } else if (remoteVer === localVer) {
            basePlainDb = fallbackPlainDb;
          }
          // 若 remoteVer < localVer（说明本机含有尚未上云的暂存草稿或刚提交完命中 API 短暂旧缓存），保留本机 fallbackPlainDb 绝不回退！
        } else if (getRes.status !== 404) {
          throw new Error(`读取 GitHub 远端版本失败 (HTTP ${getRes.status})，请检查网络或 Token 权限。`);
        }

        const applied = mutator(
          JSON.parse(JSON.stringify(basePlainDb.datasets)),
          JSON.parse(JSON.stringify(basePlainDb.auditLogs))
        );

        const nextVersion = Math.max(Number(basePlainDb.version || 0), Number(fallbackPlainDb.version || 0)) + 1;
        const auditRecord = {
          id: "LOG-" + Date.now().toString(36).toUpperCase(),
          timestamp: nowStr,
          operator: operator.name,
          roleGrade: operator.roleGrade,
          ...applied.auditEntry
        };

        const nextPlainDb = {
          version: nextVersion,
          updatedAt: nowStr,
          updatedBy: `${operator.name} (${operator.roleGrade})`,
          datasets: applied.datasets,
          auditLogs: [auditRecord, ...(basePlainDb.auditLogs || [])]
        };

        const nextEnvelope = await this.encryptDatabase(nextPlainDb, passphrase);
        const formattedJson = JSON.stringify(nextEnvelope, null, 2) + "\n";
        const commitMsg = `chore(data): v${nextVersion} synced by ${operator.name} (${operator.roleGrade}) - ${auditRecord.summary}`;

        const putBody = {
          message: commitMsg,
          content: utf8ToBase64(formattedJson),
          branch: gh.branch
        };
        if (remoteSha) putBody.sha = remoteSha;

        const putRes = await fetch(apiUrl, {
          method: "PUT",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${gh.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(putBody)
        });

        if (putRes.status === 409 && attempt === 0) {
          continue; // 自动重拉最新 SHA 并重放合并
        }
        if (putRes.status === 409) {
          throw new Error("并发写入冲突 (HTTP 409)：同一秒内恰好有其他成员推送了更新，请再点一次保存即可自动合并！");
        }
        if (!putRes.ok) {
          const errData = await putRes.json().catch(() => ({}));
          throw new Error(`推送至 GitHub 失败 (HTTP ${putRes.status})：${errData.message || "请检查 Token 是否授予了 Contents: Read and write 权限"}`);
        }

        const putResult = await putRes.json();
        const newSha = (putResult.content && putResult.content.sha) || "";
        const nextPublicCatalog = this.buildSanitizedPublicCatalog(nextPlainDb);

        // 先写入本机高版本缓存，确保即便立即按 F5 刷新也绝不会退回 GitHub Pages CDN 的旧版本
        await this.saveOfflineSnapshot(nextEnvelope, newSha, nextPublicCatalog, false);

        await this._pushPublicCatalogWithRetry(gh, nextPublicCatalog, nextVersion);

        return {
          mode: "GITHUB_SYNCED",
          plainDb: nextPlainDb,
          envelope: nextEnvelope,
          publicCatalog: nextPublicCatalog,
          pendingPush: false,
          sha: newSha,
          mergedRemote
        };
      }
    }

    /**
     * 当用户先在未绑 Token 状态下编辑了数据（pendingPush=true），随后绑定了 GitHub Token 时，
     * 一键将当前本机完整台账直推至 GitHub 云端！
     */
    async pushPendingDraftToGitHub(currentPlainDb, passphrase) {
      return this.commitAndSync({
        mutator: (datasets) => ({
          datasets,
          auditEntry: {
            action: "SYNC_DRAFT",
            datasetId: "BATCH",
            datasetTitle: `同步本机暂存台账 (${datasets.length} 项)`,
            summary: "绑定 GitHub Token 后将本机暂存修改一键双轨推送至云端"
          }
        }),
        passphrase,
        fallbackPlainDb: currentPlainDb
      });
    }
  }

  global.F308CryptoSync = F308CryptoSync;
  global.F308FormatTime = formatTimestamp;
})(window);
