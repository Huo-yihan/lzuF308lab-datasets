/**
 * LZU F308 课题组科研数据中心 v2.0
 * 核心模块 2：零外网 CDN 依赖、Retina 高分交互式科研可视化看板引擎
 * 支持 4 大维度图表渲染与“点击图表即过滤下方数据台账”双向联动
 */
(function (global) {
  "use strict";

  const PALETTE = [
    "#1d4ed8", // 兰大深海蓝
    "#0ea5e9", // 遥感天青蓝
    "#0d9488", // 生态青绿
    "#6366f1", // 计量靛紫
    "#d97706", // 干旱琥珀橙
    "#dc2626", // 政策朱砂红
    "#475569"  // 岩石灰
  ];

  const ERA_BUCKETS = [
    { key: "PRE_1990", label: "1990年以前", match: (d) => Number(d.startYear) > 0 && Number(d.startYear) < 1990 },
    { key: "1990_1999", label: "1990–1999", match: (d) => Number(d.startYear) <= 1999 && Number(d.endYear) >= 1990 },
    { key: "2000_2009", label: "2000–2009", match: (d) => Number(d.startYear) <= 2009 && Number(d.endYear) >= 2000 },
    { key: "2010_2019", label: "2010–2019", match: (d) => Number(d.startYear) <= 2019 && Number(d.endYear) >= 2010 },
    { key: "2020_NOW", label: "2020至今", match: (d) => Number(d.endYear) >= 2020 }
  ];

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  class F308Charts {
    constructor({ onFilterChange }) {
      this.onFilterChange = onFilterChange || function () {};
      this.activeChartFilter = null; // { dimension: 'era'|'spatialScale'|'dataModality'|'category', value: '...', label: '...' }
    }

    setChartFilter(dimension, value, label) {
      if (
        this.activeChartFilter &&
        this.activeChartFilter.dimension === dimension &&
        this.activeChartFilter.value === value
      ) {
        this.activeChartFilter = null;
      } else {
        this.activeChartFilter = { dimension, value, label };
      }
      this.onFilterChange(this.activeChartFilter);
    }

    clearFilter() {
      this.activeChartFilter = null;
      this.onFilterChange(null);
    }

    matchesActiveFilter(dataset) {
      if (!this.activeChartFilter) return true;
      const { dimension, value } = this.activeChartFilter;
      if (dimension === "era") {
        const bucket = ERA_BUCKETS.find((b) => b.key === value);
        return bucket ? bucket.match(dataset) : true;
      }
      return String(dataset[dimension] || "未分类") === value;
    }

    renderAll(datasets) {
      this.renderEraChart("chart-era-container", datasets);
      this.renderSpatialDonut("chart-spatial-container", datasets);
      this.renderModalityMatrix("chart-modality-container", datasets);
      this.renderCategoryBars("chart-category-container", datasets);
    }

    /* 图表 1：时间跨度覆盖直方图（SVG 矢量高清可交互） */
    renderEraChart(containerId, datasets) {
      const el = document.getElementById(containerId);
      if (!el) return;
      const total = datasets.length || 1;
      const counts = ERA_BUCKETS.map((b) => ({
        ...b,
        count: datasets.filter((d) => b.match(d)).length
      }));
      const maxCount = Math.max(...counts.map((c) => c.count), 1);

      let barsHtml = '<div class="vchart-era-wrap">';
      counts.forEach((item, idx) => {
        const heightPct = Math.max(Math.round((item.count / maxCount) * 100), item.count > 0 ? 12 : 4);
        const isSelected =
          this.activeChartFilter &&
          this.activeChartFilter.dimension === "era" &&
          this.activeChartFilter.value === item.key;
        const coverPct = Math.round((item.count / total) * 100);
        barsHtml += `
          <div class="era-col ${isSelected ? "is-active" : ""}" data-era="${item.key}" data-label="${escapeHtml(item.label)}" title="覆盖 ${escapeHtml(item.label)} 的数据集：${item.count} 项 (${coverPct}%)，点击筛选">
            <div class="era-val">${item.count}</div>
            <div class="era-bar-track">
              <div class="era-bar-fill" style="height:${heightPct}%; background:${PALETTE[idx % PALETTE.length]};"></div>
            </div>
            <div class="era-lbl">${escapeHtml(item.label)}</div>
          </div>
        `;
      });
      barsHtml += "</div>";
      el.innerHTML = barsHtml;

      el.querySelectorAll(".era-col").forEach((node) => {
        node.addEventListener("click", () => {
          this.setChartFilter("era", node.dataset.era, "研究时段：" + node.dataset.label);
        });
      });
    }

    /* 图表 2：空间尺度层级环形图（SVG 矢量圆环 + 图例联动） */
    renderSpatialDonut(containerId, datasets) {
      const el = document.getElementById(containerId);
      if (!el) return;
      const map = {};
      datasets.forEach((d) => {
        const k = (d.spatialScale || "其他尺度").trim();
        map[k] = (map[k] || 0) + 1;
      });
      const entries = Object.entries(map)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);

      const total = datasets.length;
      const radius = 52;
      const circumference = 2 * Math.PI * radius;
      let offset = 0;

      let circlesSvg = "";
      if (total === 0) {
        circlesSvg = `<circle cx="70" cy="70" r="${radius}" fill="none" stroke="#e2e8f0" stroke-width="18"></circle>`;
      } else {
        entries.forEach((item, idx) => {
          const frac = item.count / total;
          const dash = frac * circumference;
          const color = PALETTE[idx % PALETTE.length];
          const isSelected =
            this.activeChartFilter &&
            this.activeChartFilter.dimension === "spatialScale" &&
            this.activeChartFilter.value === item.name;
          circlesSvg += `
            <circle
              class="donut-seg ${isSelected ? "is-active" : ""}"
              cx="70" cy="70" r="${radius}"
              fill="none"
              stroke="${color}"
              stroke-width="${isSelected ? 22 : 17}"
              stroke-dasharray="${dash} ${circumference - dash}"
              stroke-dashoffset="${-offset}"
              data-scale="${escapeHtml(item.name)}"
            >
              <title>${escapeHtml(item.name)}: ${item.count} 项 (${Math.round(frac * 100)}%)</title>
            </circle>
          `;
          offset += dash;
        });
      }

      let legendHtml = '<div class="donut-legend">';
      entries.slice(0, 6).forEach((item, idx) => {
        const color = PALETTE[idx % PALETTE.length];
        const pct = total ? Math.round((item.count / total) * 100) : 0;
        const isSelected =
          this.activeChartFilter &&
          this.activeChartFilter.dimension === "spatialScale" &&
          this.activeChartFilter.value === item.name;
        legendHtml += `
          <div class="donut-legend-item ${isSelected ? "is-active" : ""}" data-scale="${escapeHtml(item.name)}">
            <span class="legend-dot" style="background:${color}"></span>
            <span class="legend-name">${escapeHtml(item.name)}</span>
            <span class="legend-num">${item.count} <small>(${pct}%)</small></span>
          </div>
        `;
      });
      legendHtml += "</div>";

      el.innerHTML = `
        <div class="donut-layout">
          <div class="donut-svg-box">
            <svg viewBox="0 0 140 140" width="132" height="132" style="transform: rotate(-90deg);">
              ${circlesSvg}
            </svg>
            <div class="donut-center">
              <div class="donut-total">${total}</div>
              <div class="donut-sub">空间覆盖</div>
            </div>
          </div>
          ${legendHtml}
        </div>
      `;

      el.querySelectorAll("[data-scale]").forEach((node) => {
        node.addEventListener("click", () => {
          const val = node.getAttribute("data-scale");
          this.setChartFilter("spatialScale", val, "空间尺度：" + val);
        });
      });
    }

    /* 图表 3：数据模态与格式进度矩阵 */
    renderModalityMatrix(containerId, datasets) {
      const el = document.getElementById(containerId);
      if (!el) return;
      const map = {};
      datasets.forEach((d) => {
        const k = (d.dataModality || "综合科研数据").trim();
        map[k] = (map[k] || 0) + 1;
      });
      const entries = Object.entries(map)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);

      const total = datasets.length || 1;
      let html = '<div class="modality-list">';
      entries.slice(0, 5).forEach((item, idx) => {
        const pct = Math.round((item.count / total) * 100);
        const color = PALETTE[(idx + 1) % PALETTE.length];
        const isSelected =
          this.activeChartFilter &&
          this.activeChartFilter.dimension === "dataModality" &&
          this.activeChartFilter.value === item.name;
        html += `
          <div class="modality-row ${isSelected ? "is-active" : ""}" data-mod="${escapeHtml(item.name)}" title="点击筛选 ${escapeHtml(item.name)}">
            <div class="modality-head">
              <span class="modality-title">${escapeHtml(item.name)}</span>
              <span class="modality-stat"><strong>${item.count}</strong> 项 · ${pct}%</span>
            </div>
            <div class="modality-track">
              <div class="modality-fill" style="width:${Math.max(pct, 4)}%; background:${color};"></div>
            </div>
          </div>
        `;
      });
      html += "</div>";
      el.innerHTML = html;

      el.querySelectorAll(".modality-row").forEach((node) => {
        node.addEventListener("click", () => {
          const val = node.getAttribute("data-mod");
          this.setChartFilter("dataModality", val, "数据模态：" + val);
        });
      });
    }

    /* 图表 4：学科研究主题分布排行 */
    renderCategoryBars(containerId, datasets) {
      const el = document.getElementById(containerId);
      if (!el) return;
      const map = {};
      datasets.forEach((d) => {
        const k = (d.category || "其他专题").trim();
        map[k] = (map[k] || 0) + 1;
      });
      const entries = Object.entries(map)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);

      const maxVal = Math.max(...entries.map((e) => e.count), 1);
      let html = '<div class="cat-bars-list">';
      entries.slice(0, 10).forEach((item, idx) => {
        const widthPct = Math.round((item.count / maxVal) * 100);
        const color = PALETTE[idx % PALETTE.length];
        const isSelected =
          this.activeChartFilter &&
          this.activeChartFilter.dimension === "category" &&
          this.activeChartFilter.value === item.name;
        html += `
          <div class="cat-bar-item ${isSelected ? "is-active" : ""}" data-cat="${escapeHtml(item.name)}" title="点击筛选主题：${escapeHtml(item.name)}">
            <div class="cat-bar-label">${escapeHtml(item.name)}</div>
            <div class="cat-bar-mid">
              <div class="cat-bar-bg">
                <div class="cat-bar-fg" style="width:${Math.max(widthPct, 6)}%; background:${color};"></div>
              </div>
            </div>
            <div class="cat-bar-num">${item.count}</div>
          </div>
        `;
      });
      html += "</div>";
      el.innerHTML = html;

      el.querySelectorAll(".cat-bar-item").forEach((node) => {
        node.addEventListener("click", () => {
          const val = node.getAttribute("data-cat");
          this.setChartFilter("category", val, "学科主题：" + val);
        });
      });
    }
  }

  global.F308Charts = F308Charts;
})(window);
