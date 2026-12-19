# LZU F308 Lab Scientific Data Portal (v2.4 · 公开免登录 + 内部实名加密双轨版)

兰州大学 F308 课题组科研数据中心（遥感地球观测 · 农业草地生态 · 牧户与草场地块微观调研数据库）。

## 核心架构与权限分级

1. **游客默认免登录浏览（零人名暴露）**：打开网址直接加载 `data/public.json` 中的 **80 项公开科研数据集** 与四维可视化联动看板，全程无需登录，且自动隐藏全部课题组成员/维护人姓名、组内专属条目及后台管理入口。
2. **成员/管理员实名解锁与在线同步**：点击右上角 **【登录/管理】**，填写真实中文姓名、所属组别及课题组解密口令后，浏览器本地通过 WebCrypto `AES-256-GCM`（PBKDF2 120,000 次迭代）解密 `data/datasets.enc.json` 全量 **152 项** 数据（80 项公开 + 5 项组内自算生态服务 + 67 项牧户与地块级微观调研数据），同时解锁整理人筛选、单条增删改、Excel 标准模板上传及 GitHub 直连配置。
3. **双轨自动同步（免手动传 HTML）**：绑定单仓库受限令牌（Fine-grained PAT，`Contents: Read and write`）后，无论单条修改还是拖拽上传填好的 `.xlsx` 模板，系统均会自动在浏览器端同步推送全量加密包 `data/datasets.enc.json` 与自动脱敏（剥离人名和内部条目）的公开包 `data/public.json`。
4. **国内直连零外网 CDN 阻塞**：所有图表渲染引擎与原生 `.xlsx` 解析模块均同源存放于 `vendor/`，无任何第三方公网 CDN 依赖，配合时间戳防缓存校验确保每次打开均为最新完整版。

## 目录结构

```text
lzuF308lab-datasets/
├── index.html                                  # 数据中心前端主界面（公开免登录 + 实名管理双模式）
├── .nojekyll                                   # GitHub Pages 静态直通标识
├── .gitignore                                  # 拦截本地明文台账误提交
├── data/
│   ├── public.json                             # 脱敏公开数据目录（80项公开数据，不含任何人名与组内数据）
│   └── datasets.enc.json                       # 全量152项加密数据仓（AES-256-GCM 密文 + 实名审计日志）
├── templates/
│   └── LZU_F308_数据录入标准模板.xlsx          # 带下拉菜单、校验公式与统计看板的 Excel 批量更新模板
├── vendor/
│   ├── f308-crypto-sync.js                     # 实名门禁、AES-256-GCM 加解密、GitHub API 双文件同步引擎
│   ├── f308-charts.js                          # 零外网依赖四维联动可视化看板引擎
│   ├── f308-xlsx-engine.js                     # 浏览器原生 Excel (.xlsx) 读写引擎
│   └── f308-importer.js                        # Excel 模板字段映射、增量合并与导出模块
├── tools/
│   └── migrate_v1_to_v2.py                     # 管理员本地命令行加密打包辅助脚本（可选）
└── .github/workflows/
    └── validate-data.yml                       # 自动校验加密包完整性与公开包零人名泄露防线
```
