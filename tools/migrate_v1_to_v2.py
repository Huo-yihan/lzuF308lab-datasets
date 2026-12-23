#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LZU F308 课题组科研数据中心 v2.0 - 本地管理员数据加密打包辅助脚本
用途：支持在本地 Windows/Mac 环境下直接将课题组 Excel (.xlsx) / CSV (.csv) / JSON (.json) 台账
一键加密生成符合浏览器 WebCrypto AES-256-GCM 规范的 data/datasets.enc.json。

依赖安装：pip install cryptography pandas openpyxl
用法示例：python tools/migrate_v1_to_v2.py --input 旧版导出79项台账.xlsx --output data/datasets.enc.json
"""
import os
import sys
import json
import base64
import getpass
import argparse
from datetime import datetime
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def encrypt_payload(plain_db: dict, passphrase: str) -> dict:
    salt = os.urandom(16)
    iv = os.urandom(12)
    iterations = 120000
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
    key = kdf.derive(passphrase.encode("utf-8"))
    ct = AESGCM(key).encrypt(iv, json.dumps(plain_db, ensure_ascii=False).encode("utf-8"), None)
    return {
        "schema": "LZU_F308_ENC_DB_V2",
        "version": plain_db["version"],
        "updatedAt": plain_db["updatedAt"],
        "updatedBy": plain_db["updatedBy"],
        "recordCount": len(plain_db["datasets"]),
        "kdf": {
            "name": "PBKDF2",
            "hash": "SHA-256",
            "iterations": iterations,
            "salt": base64.b64encode(salt).decode("ascii"),
        },
        "cipher": {
            "name": "AES-GCM",
            "length": 256,
            "iv": base64.b64encode(iv).decode("ascii"),
        },
        "ciphertext": base64.b64encode(ct).decode("ascii"),
    }


def load_records(input_path: str, operator: str) -> list:
    ext = os.path.splitext(input_path)[1].lower()
    if ext == ".json":
        with open(input_path, "r", encoding="utf-8") as f:
            raw = json.load(f)
        rows = raw["datasets"] if isinstance(raw, dict) and "datasets" in raw else raw
    else:
        import pandas as pd
        df = pd.read_excel(input_path) if ext in (".xlsx", ".xls") else pd.read_csv(input_path)
        rows = df.fillna("").to_dict(orient="records")

    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    normalized = []
    for idx, r in enumerate(rows, 1):
        title = str(r.get("title") or r.get("数据集名称") or r.get("名称") or "").strip()
        if not title:
            continue
        normalized.append({
            "id": str(r.get("id") or r.get("数据编号") or f"F308-DS-{idx:03d}").strip(),
            "title": title,
            "institution": str(r.get("institution") or r.get("发布机构/来源") or r.get("来源") or "公开科研数据源").strip(),
            "category": str(r.get("category") or r.get("学科主题分类") or r.get("分类") or "综合地理与遥感").strip(),
            "dataModality": str(r.get("dataModality") or r.get("数据模态") or r.get("格式") or "遥感与气象栅格").strip(),
            "spatialScale": str(r.get("spatialScale") or r.get("空间尺度") or "全国省市县级").strip(),
            "resolution": str(r.get("resolution") or r.get("空间分辨率与坐标系") or r.get("分辨率") or "详见源说明").strip(),
            "startYear": int(r.get("startYear") or r.get("起始年份") or 2000),
            "endYear": int(r.get("endYear") or r.get("截止年份") or 2024),
            "temporalFreq": str(r.get("temporalFreq") or r.get("时间频率") or "年度").strip(),
            "accessLevel": "LAB_INTERNAL" if str(r.get("accessLevel") or r.get("开放级别") or "") in ("LAB_INTERNAL", "组内受限", "私有") else "PUBLIC",
            "url": str(r.get("url") or r.get("访问/下载链接") or r.get("链接") or "").strip(),
            "extractCode": str(r.get("extractCode") or r.get("提取码") or "公开免密").strip(),
            "variables": str(r.get("variables") or r.get("核心变量/波段") or "").strip(),
            "citation": str(r.get("citation") or r.get("标准文献引用") or "").strip(),
            "notes": str(r.get("notes") or r.get("备注说明") or r.get("备注") or "").strip(),
            "updatedBy": operator,
            "updatedAt": now_str,
        })
    return normalized


def main():
    parser = argparse.ArgumentParser(description="LZU F308 数据库本地加密迁移工具")
    parser.add_argument("--input", required=True, help="输入的 Excel (.xlsx) / CSV / JSON 台账路径")
    parser.add_argument("--output", default="data/datasets.enc.json", help="输出的加密 JSON 路径")
    parser.add_argument("--operator", default="霍一韩 (管理员)", help="实名维护人标识")
    parser.add_argument("--version", type=int, default=2, help="设定数据包版本号")
    args = parser.parse_args()

    pwd = getpass.getpass("请输入课题组加密口令（输入时不回显）：").strip()
    if len(pwd) < 4:
        print("错误：口令不能为空。")
        sys.exit(1)

    datasets = load_records(args.input, args.operator)
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    plain_db = {
        "version": args.version,
        "updatedAt": now_str,
        "updatedBy": args.operator,
        "datasets": datasets,
        "auditLogs": [{
            "id": "LOG-CLI-MIGRATE",
            "timestamp": now_str,
            "operator": args.operator.split()[0],
            "roleGrade": "管理员",
            "action": "CLI_MIGRATE",
            "datasetId": "BATCH",
            "datasetTitle": f"本地脚本导入 ({len(datasets)} 项)",
            "summary": f"通过 migrate_v1_to_v2.py 加密生成 {len(datasets)} 项科研数据"
        }]
    }

    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    env = encrypt_payload(plain_db, pwd)
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(env, f, ensure_ascii=False, indent=2)

    pub_datasets = []
    for d in datasets:
        if d.get("accessLevel") == "PUBLIC":
            copy_d = {k: v for k, v in d.items() if k not in ("updatedBy", "curator")}
            pub_datasets.append(copy_d)
    pub_path = os.path.join(os.path.dirname(os.path.abspath(args.output)), "public.json")
    pub_catalog = {
        "schema": "LZU_F308_PUBLIC_DB_V2.4",
        "version": args.version,
        "updatedAt": now_str,
        "recordCount": len(pub_datasets),
        "datasets": pub_datasets,
    }
    with open(pub_path, "w", encoding="utf-8") as f:
        json.dump(pub_catalog, f, ensure_ascii=False, indent=2)
    print(f"[成功] 已加密打包 {len(datasets)} 项全量数据 -> {args.output}，并同步生成 {len(pub_datasets)} 项脱敏公开目录 -> {pub_path} (v{args.version})")


if __name__ == "__main__":
    main()
