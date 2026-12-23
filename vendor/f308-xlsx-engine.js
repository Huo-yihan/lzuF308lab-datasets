/**
 * LZU F308 课题组科研数据中心 v2.1
 * 核心模块 4：零外网 CDN 依赖、纯浏览器原生 Excel (.xlsx) 读写引擎
 */
(function (global) {
  "use strict";

  const CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      idx = idx * 26 + (letters.charCodeAt(i) - 64);
    }
    return idx - 1;
  }

  function colIndexToLetters(idx) {
    let n = idx + 1;
    let s = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function escapeXml(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  async function inflateRawBytes(compressedBytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("当前浏览器版本较旧，不支持原生 .xlsx 解压，请使用新版 Edge / Chrome 浏览器或在 Excel 中另存为 CSV 上传。");
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const res = new Response(ds.readable);
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  }

  async function unzipXlsxEntries(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    const len = bytes.length;

    let eocdOffset = -1;
    const minSearch = Math.max(0, len - 65558);
    for (let i = len - 22; i >= minSearch; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) {
      throw new Error("无法识别的文件格式：请上传标准的 .xlsx 工作簿（若为旧版 .xls，请在 Excel 中另存为 .xlsx）。");
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder("utf-8");
    const entries = {};

    for (let e = 0; e < totalEntries; e++) {
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const method = view.getUint16(cdOffset + 10, true);
      const compSize = view.getUint32(cdOffset + 20, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localOffset = view.getUint32(cdOffset + 42, true);

      const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      cdOffset += 46 + nameLen + extraLen + commentLen;

      if (!/^(xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/worksheets\/sheet\d+\.xml)$/i.test(name)) {
        continue;
      }

      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

      let contentBytes;
      if (method === 0) {
        contentBytes = rawSlice;
      } else if (method === 8) {
        contentBytes = await inflateRawBytes(rawSlice);
      } else {
        throw new Error("不支持的压缩算法 (method=" + method + ")");
      }
      entries[name] = decoder.decode(contentBytes);
    }
    return entries;
  }

  function extractTextWithoutPhonetic(parentNode) {
    let out = "";
    const children = parentNode.childNodes;
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (node.nodeType !== 1) continue;
      const local = node.localName || node.nodeName.split(":").pop();
      if (local === "rPh" || local === "phoneticPr") continue;
      if (local === "t") {
        out += node.textContent || "";
      } else if (local === "r") {
        const tNodes = node.getElementsByTagName("*");
        for (let j = 0; j < tNodes.length; j++) {
          const tn = tNodes[j];
          const tLocal = tn.localName || tn.nodeName.split(":").pop();
          if (tLocal === "t") out += tn.textContent || "";
        }
      }
    }
    return out;
  }

  class F308XlsxEngine {
    static async parseWorkbookToRows(arrayBuffer) {
      const entries = await unzipXlsxEntries(arrayBuffer);
      const parser = new DOMParser();

      const sharedStrings = [];
      if (entries["xl/sharedStrings.xml"]) {
        const ssDoc = parser.parseFromString(entries["xl/sharedStrings.xml"], "application/xml");
        const siList = ssDoc.getElementsByTagName("*");
        for (let i = 0; i < siList.length; i++) {
          const el = siList[i];
          const local = el.localName || el.nodeName.split(":").pop();
          if (local === "si") {
            sharedStrings.push(extractTextWithoutPhonetic(el));
          }
        }
      }

      let targetSheetPath = "xl/worksheets/sheet1.xml";
      if (entries["xl/workbook.xml"] && entries["xl/_rels/workbook.xml.rels"]) {
        const wbDoc = parser.parseFromString(entries["xl/workbook.xml"], "application/xml");
        const relDoc = parser.parseFromString(entries["xl/_rels/workbook.xml.rels"], "application/xml");
        const relMap = {};
        const relNodes = relDoc.getElementsByTagName("*");
        for (let i = 0; i < relNodes.length; i++) {
          const rn = relNodes[i];
          if ((rn.localName || rn.nodeName) === "Relationship") {
            const id = rn.getAttribute("Id");
            let target = rn.getAttribute("Target") || "";
            if (target.startsWith("/")) target = target.slice(1);
            else if (!target.startsWith("xl/")) target = "xl/" + target;
            relMap[id] = target;
          }
        }

        const sheetNodes = wbDoc.getElementsByTagName("*");
        let firstRid = null;
        let preferredRid = null;
        for (let i = 0; i < sheetNodes.length; i++) {
          const sn = sheetNodes[i];
          if ((sn.localName || sn.nodeName.split(":").pop()) === "sheet") {
            const sName = sn.getAttribute("name") || "";
            const rid = sn.getAttribute("r:id") || sn.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
            if (!firstRid && rid) firstRid = rid;
            if (!preferredRid && /录入|台账|数据|dataset|main/i.test(sName) && !/统计|看板|字典|规范/.test(sName)) {
              preferredRid = rid;
            }
          }
        }
        const chosenRid = preferredRid || firstRid;
        if (chosenRid && relMap[chosenRid] && entries[relMap[chosenRid]]) {
          targetSheetPath = relMap[chosenRid];
        }
      }

      const sheetXml = entries[targetSheetPath] || Object.entries(entries).find(([k]) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))?.[1];
      if (!sheetXml) throw new Error("在 Excel 文件中未找到有效的工作表数据。");

      const sheetDoc = parser.parseFromString(sheetXml, "application/xml");
      const allNodes = sheetDoc.getElementsByTagName("*");
      const rows = [];

      for (let i = 0; i < allNodes.length; i++) {
        const rowEl = allNodes[i];
        if ((rowEl.localName || rowEl.nodeName.split(":").pop()) !== "row") continue;

        const rowArr = [];
        const cellChildren = rowEl.childNodes;
        for (let c = 0; c < cellChildren.length; c++) {
          const cellEl = cellChildren[c];
          if (cellEl.nodeType !== 1) continue;
          if ((cellEl.localName || cellEl.nodeName.split(":").pop()) !== "c") continue;

          const ref = cellEl.getAttribute("r") || "";
          const colMatch = ref.match(/^([A-Z]+)/i);
          const colIdx = colMatch ? colLettersToIndex(colMatch[1].toUpperCase()) : rowArr.length;
          const cellType = cellEl.getAttribute("t") || "n";

          let val = "";
          if (cellType === "inlineStr") {
            for (let k = 0; k < cellEl.childNodes.length; k++) {
              const cn = cellEl.childNodes[k];
              if (cn.nodeType === 1 && (cn.localName || cn.nodeName.split(":").pop()) === "is") {
                val = extractTextWithoutPhonetic(cn);
              }
            }
          } else {
            let rawV = "";
            for (let k = 0; k < cellEl.childNodes.length; k++) {
              const cn = cellEl.childNodes[k];
              if (cn.nodeType === 1 && (cn.localName || cn.nodeName.split(":").pop()) === "v") {
                rawV = cn.textContent || "";
                break;
              }
            }
            if (cellType === "s") {
              const sIdx = parseInt(rawV, 10);
              val = !isNaN(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : "";
            } else if (cellType === "b") {
              val = rawV === "1" ? "TRUE" : "FALSE";
            } else if (cellType === "e") {
              val = "";
            } else {
              val = rawV;
            }
          }

          while (rowArr.length <= colIdx) rowArr.push("");
          rowArr[colIdx] = String(val).trim();
        }

        if (rowArr.some((cell) => cell !== "")) {
          rows.push(rowArr);
        }
      }
      return rows;
    }

    static exportDatasetsToXlsxBlob(datasets) {
      const headers = [
        "数据编号",
        "数据集名称 ★",
        "发布机构/来源",
        "学科主题分类 ★",
        "数据模态 ★",
        "空间尺度 ★",
        "空间分辨率与量级",
        "起始年份 ★",
        "截止年份 ★",
        "时间频率",
        "开放级别 ★",
        "主下载链接",
        "国内/备用源链接",
        "关联论文/DOI链接",
        "提取码/获取说明",
        "核心变量与摘要",
        "标准文献引用",
        "备注说明",
        "维护/整理人实名"
      ];

      const allRows = [
        [`兰州大学 F308 课题组科研数据中心 (v2.4 · ${datasets.length}项全量库) · 当前全量可编辑台账导出（在 Excel 中修改或新增行后保存，可直接拖回网页【上传 Excel 更新】同步）`],
        headers
      ];

      datasets.forEach((d) => {
        const tierText = d.accessLevel === "LAB_INTERNAL" ? (d.tierLabel && d.tierLabel !== "公开数据" ? d.tierLabel : "课题组内部受限") : "公开数据";
        allRows.push([
          d.id || "",
          d.title || "",
          d.institution || "",
          d.category || "",
          d.dataModality || "",
          d.spatialScale || "",
          d.resolution || "",
          Number(d.startYear) || 2000,
          Number(d.endYear) || 2024,
          d.temporalFreq || "年度 / 多期",
          tierText,
          d.url || "",
          d.dataUrl2 || "",
          d.paperUrl || "",
          d.extractCode || "",
          d.variables || "",
          d.citation || "",
          d.notes || "",
          d.updatedBy || ""
        ]);
      });

      let sheetRowsXml = "";
      for (let r = 0; r < allRows.length; r++) {
        const rowNum = r + 1;
        const row = allRows[r];
        let cellsXml = "";
        for (let c = 0; c < row.length; c++) {
          const ref = colIndexToLetters(c) + rowNum;
          const val = row[c];
          const styleAttr = r === 0 ? ' s="1"' : r === 1 ? ' s="2"' : "";
          if (typeof val === "number" && !isNaN(val)) {
            cellsXml += `<c r="${ref}"${styleAttr}><v>${val}</v></c>`;
          } else {
            cellsXml += `<c r="${ref}"${styleAttr} t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
          }
        }
        sheetRowsXml += `<row r="${rowNum}" ht="${r <= 1 ? 26 : 21}" customHeight="1">${cellsXml}</row>`;
      }

      const colWidths = [15, 36, 24, 22, 20, 18, 18, 12, 12, 15, 16, 36, 26, 28, 16, 32, 32, 26, 16];
      const colsXml = "<cols>" + colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("") + "</cols>";

      const files = {
        "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
        "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
        "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="1_数据录入主台账" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
        "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
        "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="3">
    <font><sz val="10"/><color rgb="FF0F172A"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF14284B"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`,
        "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  ${colsXml}
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`
      };

      const enc = new TextEncoder();
      const localParts = [];
      const cdParts = [];
      let offset = 0;
      const fileEntries = Object.entries(files);

      for (const [name, xmlContent] of fileEntries) {
        const nameBytes = enc.encode(name);
        const dataBytes = enc.encode(xmlContent);
        const crc = crc32(dataBytes);
        const size = dataBytes.length;

        const lh = new Uint8Array(30 + nameBytes.length);
        const lhv = new DataView(lh.buffer);
        lhv.setUint32(0, 0x04034b50, true);
        lhv.setUint16(4, 20, true);
        lhv.setUint16(6, 0x0800, true);
        lhv.setUint16(8, 0, true);
        lhv.setUint32(14, crc, true);
        lhv.setUint32(18, size, true);
        lhv.setUint32(22, size, true);
        lhv.setUint16(26, nameBytes.length, true);
        lh.set(nameBytes, 30);

        const cd = new Uint8Array(46 + nameBytes.length);
        const cdv = new DataView(cd.buffer);
        cdv.setUint32(0, 0x02014b50, true);
        cdv.setUint16(4, 20, true);
        cdv.setUint16(6, 20, true);
        cdv.setUint16(8, 0x0800, true);
        cdv.setUint16(10, 0, true);
        cdv.setUint32(16, crc, true);
        cdv.setUint32(20, size, true);
        cdv.setUint32(24, size, true);
        cdv.setUint16(28, nameBytes.length, true);
        cdv.setUint32(42, offset, true);
        cd.set(nameBytes, 46);

        localParts.push(lh, dataBytes);
        cdParts.push(cd);
        offset += lh.length + dataBytes.length;
      }

      const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
      const eocd = new Uint8Array(22);
      const eocdv = new DataView(eocd.buffer);
      eocdv.setUint32(0, 0x06054b50, true);
      eocdv.setUint16(8, fileEntries.length, true);
      eocdv.setUint16(10, fileEntries.length, true);
      eocdv.setUint32(12, cdSize, true);
      eocdv.setUint32(16, offset, true);

      return new Blob([...localParts, ...cdParts, eocd], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      });
    }
  }

  global.F308XlsxEngine = F308XlsxEngine;
})(window);
