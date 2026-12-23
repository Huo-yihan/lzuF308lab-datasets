/**
 * LZU F308 课题组科研数据中心 v2.2
 * 核心模块 3：标准 Excel 模板 (.xlsx) 直传解析、152项全字段无损映射与导出引擎
 */
(function (global) {
  "use strict";

  const HEADER_ALIASES = {
    id: ["id", "编号", "序号", "数据编号", "datasetid", "codeid"],
    title: ["title", "name", "名称", "数据集名称", "数据名称", "数据集", "资源名称", "题名"],
    institution: ["institution", "source", "publisher", "platform", "机构", "来源", "发布机构", "发布机构来源", "数据源", "制作团队", "平台", "来源平台", "来源机构"],
    category: ["category", "theme", "domain", "type", "分类", "类别", "主题", "学科分类", "学科主题分类", "领域分类", "领域", "数据分类", "专题"],
    dataModality: ["datamodality", "modality", "format", "数据类型", "数据格式", "数据模态", "模态", "格式", "存储格式"],
    spatialScale: ["spatialscale", "region", "空间尺度", "空间范围", "区域范围", "覆盖范围", "区域"],
    resolution: ["resolution", "scale", "crs", "空间分辨率", "分辨率", "精度", "坐标系", "空间分辨率与坐标系", "空间分辨率与量级", "量级"],
    yearRange: ["year", "years", "period", "timespan", "timerange", "年份", "时间范围", "时间跨度", "时间覆盖", "起止年份", "时间区间", "年限"],
    startYear: ["startyear", "起始年份", "开始年份", "起始年"],
    endYear: ["endyear", "结束年份", "截止年份", "终止年份", "最新年份"],
    temporalFreq: ["temporalfreq", "frequency", "freq", "freqgroup", "时间分辨率", "时间频率", "时间频次", "更新频率", "频率", "周期"],
    accessLevel: ["accesslevel", "access", "tier", "tierlabel", "level", "开放级别", "开放层级", "可见权限", "权限", "访问级别", "是否公开", "公开性", "共享级别"],
    url: ["url", "dataurl", "link", "href", "主下载链接", "数据下载链接", "链接", "下载链接", "访问下载链接", "网址", "访问地址", "获取链接", "网盘链接", "数据链接", "地址"],
    dataUrl2: ["dataurl2", "backupurl", "国内备用源链接", "备用源链接", "备用源", "国内源", "备用链接"],
    paperUrl: ["paperurl", "doiurl", "关联论文doi链接", "论文doi链接", "论文链接", "关联论文", "文献链接"],
    extractCode: ["extractcode", "code", "提取码", "提取码获取说明", "访问码", "网盘提取码"],
    variables: ["variables", "summary", "fields", "bands", "indicators", "核心变量与摘要", "变量", "核心变量", "核心变量波段", "指标", "波段", "字段说明", "包含指标", "摘要"],
    citation: ["citation", "reference", "bib", "引用", "文献引用", "标准文献引用", "引用格式", "参考论文", "致谢"],
    notes: ["notes", "note", "remark", "description", "desc", "备注", "备注说明", "说明", "简介", "数据说明", "详情", "注意事项"],
    updatedBy: ["updatedby", "curator", "operator", "维护整理人实名", "整理负责人", "整理人", "维护人", "维护人实名", "最后维护人", "录入人"],
    _ignoreStatus: ["自动校验状态", "校验状态", "validation", "公式列"]
  };

  function normalizeHeader(h) {
    return String(h || "")
      .replace(/（[^）]*）|\([^)]*\)/g, "")
      .replace(/[★☆*]/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s_\-【】\[\]:：/\\·]/g, "");
  }

  function matchFieldKey(rawHeader) {
    const clean = normalizeHeader(rawHeader);
    if (!clean) return null;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      for (const alias of aliases) {
        if (clean === normalizeHeader(alias)) return field === "_ignoreStatus" ? null : field;
      }
    }
    // 优先精确包含长别名（避免 dataUrl2 / paperUrl 被普通 url 抢先匹配）
    const orderedFields = ["dataUrl2", "paperUrl", ...Object.keys(HEADER_ALIASES).filter((k) => k !== "dataUrl2" && k !== "paperUrl")];
    for (const field of orderedFields) {
      for (const alias of HEADER_ALIASES[field]) {
        const normAlias = normalizeHeader(alias);
        if (normAlias.length >= 2 && clean.includes(normAlias)) {
          return field === "_ignoreStatus" ? null : field;
        }
      }
    }
    return null;
  }

  function parseYearSpan(rawVal, currentStart, currentEnd) {
    const sNum = Number(String(currentStart || "").replace(/[^\d]/g, ""));
    const eNum = Number(String(currentEnd || "").replace(/[^\d]/g, ""));
    if (sNum >= 1800 && eNum >= 1800) {
      return { startYear: Math.min(sNum, eNum), endYear: Math.max(sNum, eNum) };
    }
    const str = String(rawVal || "").trim();
    const matches = str.match(/(18\d{2}|19\d{2}|20\d{2}|2100)/g);
    if (matches && matches.length >= 2) {
      const nums = matches.map(Number);
      return { startYear: Math.min(...nums), endYear: Math.max(...nums) };
    }
    if (matches && matches.length === 1) {
      const y = Number(matches[0]);
      const isPresent = /至今|现在|present|now/i.test(str);
      return { startYear: y, endYear: isPresent ? new Date().getFullYear() : y };
    }
    return {
      startYear: sNum >= 1800 ? sNum : 2000,
      endYear: eNum >= 1800 ? eNum : (sNum >= 1800 ? sNum : 2024)
    };
  }

  function inferAccessAndTier(rawAccess, rawCategory, rawResolution) {
    const s = String(rawAccess || "").trim();
    const sLow = s.toLowerCase();
    if (/自算|self_calc/.test(sLow) || String(rawCategory || "").includes("自算")) {
      return { accessLevel: "LAB_INTERNAL", tierLabel: "课题组自算" };
    }
    if (/地块/.test(sLow) || (/(internal|micro_survey|调研|受限|内部|私有)/.test(sLow) && String(rawResolution || "").includes("地块"))) {
      return { accessLevel: "LAB_INTERNAL", tierLabel: "内部调研·地块级" };
    }
    if (/户级|调研|micro_survey/.test(sLow)) {
      return { accessLevel: "LAB_INTERNAL", tierLabel: "内部调研·户级" };
    }
    if (/internal|private|lab|组内|内部|私有|未发表|受限|保密/.test(sLow)) {
      return { accessLevel: "LAB_INTERNAL", tierLabel: s && s !== "LAB_INTERNAL" ? s : "组内受限" };
    }
    return { accessLevel: "PUBLIC", tierLabel: "公开数据" };
  }

  function standardizeRecord(rawObj, idx, operatorLabel) {
    const title = String(rawObj.title || rawObj.name || rawObj["名称"] || "").trim();
    if (!title) return null;

    const rawId = String(rawObj.id || "").trim();
    if (/^\[示例\]|^【示例】/i.test(title) || /^EXAMPLE-\d+$/i.test(rawId)) {
      return null;
    }

    const years = parseYearSpan(
      rawObj.yearRange || rawObj.period || rawObj.years || "",
      rawObj.startYear,
      rawObj.endYear
    );
    const tierInfo = inferAccessAndTier(
      rawObj.tierLabel || rawObj.accessLevel,
      rawObj.category,
      rawObj.resolution
    );

    let sp = String(rawObj.spatialScale || "中国").trim();
    if (sp === "内蒙") sp = "内蒙古";

    return {
      id: rawId,
      title: title,
      institution: String(rawObj.institution || "公开科研数据源").trim(),
      category: String(rawObj.category || "土地覆盖与植被").trim(),
      dataModality: String(rawObj.dataModality || "遥感与气象栅格").trim(),
      spatialScale: sp,
      resolution: String(rawObj.resolution || "详见源数据说明").trim(),
      startYear: years.startYear,
      endYear: years.endYear,
      temporalFreq: String(rawObj.temporalFreq || "年度 / 多期").trim(),
      accessLevel: tierInfo.accessLevel,
      tierLabel: tierInfo.tierLabel,
      url: String(rawObj.url || "").trim(),
      dataUrl2: String(rawObj.dataUrl2 || "").trim(),
      paperUrl: String(rawObj.paperUrl || "").trim(),
      extractCode: String(rawObj.extractCode || (tierInfo.accessLevel === "PUBLIC" ? "公开免密/官网获取" : "课题组内部受限")).trim(),
      variables: String(rawObj.variables || "").trim(),
      citation: String(rawObj.citation || "").trim(),
      notes: String(rawObj.notes || "").trim(),
      updatedBy: String(rawObj.updatedBy || "").trim() || operatorLabel || "模板批量同步",
      updatedAt: global.F308FormatTime ? global.F308FormatTime() : new Date().toISOString()
    };
  }

  function parseDelimitedText(text) {
    const trimmed = String(text || "").replace(/^\uFEFF/, "").trim();
    if (!trimmed) return [];
    const firstLine = trimmed.split(/\r?\n/)[0] || "";
    const tabCount = (firstLine.match(/\t/g) || []).length;
    const commaCount = (firstLine.match(/,/g) || []).length;
    const delimiter = tabCount >= 1 ? "\t" : commaCount >= 1 ? "," : "\t";

    const rows = [];
    let curRow = [];
    let curVal = "";
    let inQuotes = false;

    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      const next = trimmed[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          curVal += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          curVal += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === delimiter) {
          curRow.push(curVal.trim());
          curVal = "";
        } else if (ch === "\r" && next === "\n") {
          curRow.push(curVal.trim());
          if (curRow.some((c) => c !== "")) rows.push(curRow);
          curRow = [];
          curVal = "";
          i++;
        } else if (ch === "\n") {
          curRow.push(curVal.trim());
          if (curRow.some((c) => c !== "")) rows.push(curRow);
          curRow = [];
          curVal = "";
        } else {
          curVal += ch;
        }
      }
    }
    curRow.push(curVal.trim());
    if (curRow.some((c) => c !== "")) rows.push(curRow);
    return rows;
  }

  class F308Importer {
    static parseRowsMatrix(rows, operatorLabel) {
      if (!Array.isArray(rows) || rows.length === 0) {
        throw new Error("表格内容为空，未检测到有效行。");
      }

      let headerRowIdx = -1;
      let colMapping = [];
      const scanLimit = Math.min(rows.length, 10);
      for (let r = 0; r < scanLimit; r++) {
        const candidateMap = rows[r].map((cell) => matchFieldKey(cell));
        const hitCount = candidateMap.filter(Boolean).length;
        if (hitCount >= 2 && (candidateMap.includes("title") || candidateMap.includes("url"))) {
          headerRowIdx = r;
          colMapping = candidateMap;
          break;
        }
      }

      let startRowIdx = 0;
      if (headerRowIdx >= 0) {
        startRowIdx = headerRowIdx + 1;
      } else {
        startRowIdx = 0;
        colMapping = ["title", "yearRange", "resolution", "spatialScale", "url", "citation", "updatedBy"];
      }

      const results = [];
      for (let r = startRowIdx; r < rows.length; r++) {
        const row = rows[r];
        if (!row || !row.some((c) => String(c || "").trim() !== "")) continue;

        const nonFormulaCells = row.filter((c, idx) => colMapping[idx] !== null && String(c || "").trim() !== "");
        if (nonFormulaCells.length === 0) continue;

        const temp = {};
        for (let c = 0; c < row.length; c++) {
          const key = colMapping[c];
          if (key && row[c] !== undefined && String(row[c]).trim() !== "") {
            temp[key] = String(row[c]).trim();
          }
        }

        if (!temp.title && headerRowIdx < 0) {
          const firstNonNum = row.find((cell) => cell && !/^\d+$/.test(cell) && !/^https?:\/\//i.test(cell));
          if (firstNonNum) temp.title = firstNonNum;
        }
        if (!temp.url && headerRowIdx < 0) {
          const firstUrl = row.find((cell) => /^https?:\/\//i.test(cell));
          if (firstUrl) temp.url = firstUrl;
        }

        const std = standardizeRecord(temp, results.length, operatorLabel);
        if (std) results.push(std);
      }

      if (results.length === 0) {
        throw new Error("未检测到新填写的有效数据行（模板前两行 [示例] 会自动跳过，请确认已从第 6 行起填写真实数据并保存）。");
      }
      return results;
    }

    static async parseXlsxBuffer(arrayBuffer, operatorLabel) {
      if (!global.F308XlsxEngine) throw new Error("Excel 原生解析引擎未加载。");
      const rows = await global.F308XlsxEngine.parseWorkbookToRows(arrayBuffer);
      return F308Importer.parseRowsMatrix(rows, operatorLabel);
    }

    static parseTableText(rawText, operatorLabel) {
      const trimmed = String(rawText || "").trim();
      if (!trimmed) throw new Error("粘贴或导入的文本内容为空。");
      if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
        return F308Importer.parseJsonText(trimmed, operatorLabel);
      }
      const rows = parseDelimitedText(trimmed);
      return F308Importer.parseRowsMatrix(rows, operatorLabel);
    }

    static extractFromLegacyHtml(htmlText, operatorLabel) {
      const raw = String(htmlText || "");
      if (!raw.trim()) throw new Error("上传的 HTML 文件内容为空。");
      const doc = new DOMParser().parseFromString(raw, "text/html");

      // 优先尝试从旧版内嵌 JSON 脚本变量中提取数据集数组
      const scripts = Array.from(doc.querySelectorAll("script"));
      for (const sc of scripts) {
        const txt = sc.textContent || "";
        const match = txt.match(/(?:datasets|DATASETS|initialData|RAW_DATASETS)\s*=\s*(\[[\s\S]*?\])\s*;/);
        if (match && match[1]) {
          try {
            return F308Importer.parseJsonText(match[1], operatorLabel);
          } catch (e) {}
        }
      }

      // 退回解析 HTML <table> 表格行
      const table = doc.querySelector("table");
      if (table) {
        const rows = Array.from(table.querySelectorAll("tr")).map((tr) =>
          Array.from(tr.querySelectorAll("th, td")).map((cell) => (cell.textContent || "").trim())
        );
        if (rows.length > 1) {
          return F308Importer.parseRowsMatrix(rows, operatorLabel);
        }
      }
      throw new Error("未能在该 HTML 文件中识别出旧版数据集数组或有效表格，请优先上传 .xlsx / .csv / .json 台账。");
    }

    static parseJsonText(jsonStr, operatorLabel) {
      let parsed;
      try {
        parsed = JSON.parse(jsonStr);
      } catch (e) {
        throw new Error("JSON 语法解析失败：" + e.message);
      }
      if (parsed && parsed.ciphertext && parsed.schema === "LZU_F308_ENC_DB_V2") {
        throw new Error("您选择的是加密数据包 datasets.enc.json，请直接使用口令解锁或放入仓库 data/ 目录。");
      }
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.datasets)
          ? parsed.datasets
          : Array.isArray(parsed.data)
            ? parsed.data
            : null;
      if (!arr) throw new Error("JSON 中未找到数据集数组。");

      const results = [];
      arr.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const mapped = {};
        for (const [k, v] of Object.entries(item)) {
          const targetKey = matchFieldKey(k) || k;
          mapped[targetKey] = v;
        }
        if (item.tierLabel) mapped.tierLabel = item.tierLabel;
        if (item.dataUrl2) mapped.dataUrl2 = item.dataUrl2;
        if (item.paperUrl) mapped.paperUrl = item.paperUrl;
        const std = standardizeRecord(mapped, idx, operatorLabel);
        if (std) results.push(std);
      });
      if (!results.length) throw new Error("JSON 中未提取到有效的数据集条目。");
      return results;
    }

    static exportToEditableXlsx(datasets, filename) {
      const blob = global.F308XlsxEngine.exportDatasetsToXlsxBlob(datasets);
      F308Importer.triggerDownload(blob, filename);
    }

    static exportToExcelCsv(datasets, filename) {
      const headers = [
        "数据编号", "数据集名称", "发布机构/来源", "学科主题分类", "数据模态",
        "空间尺度", "空间分辨率与量级", "起始年份", "截止年份", "时间频率",
        "开放级别", "主下载链接", "国内/备用源链接", "关联论文/DOI链接", "提取码/获取说明",
        "核心变量与摘要", "标准文献引用", "备注说明", "维护/整理人实名", "更新时间"
      ];
      const escapeCsv = (val) => {
        const s = String(val === undefined || val === null ? "" : val);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const lines = [headers.join(",")];
      datasets.forEach((d) => {
        const tierText = d.accessLevel === "LAB_INTERNAL" ? (d.tierLabel && d.tierLabel !== "公开数据" ? d.tierLabel : "组内受限") : "公开数据";
        lines.push([
          d.id, d.title, d.institution, d.category, d.dataModality,
          d.spatialScale, d.resolution, d.startYear, d.endYear, d.temporalFreq,
          tierText, d.url, d.dataUrl2 || "", d.paperUrl || "", d.extractCode,
          d.variables, d.citation, d.notes, d.updatedBy, d.updatedAt
        ].map(escapeCsv).join(","));
      });
      const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
      F308Importer.triggerDownload(blob, filename);
    }

    static triggerDownload(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 200);
    }
  }

  global.F308Importer = F308Importer;
})(window);
