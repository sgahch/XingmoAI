from __future__ import annotations

import io
import tempfile
import unittest
import zipfile
from pathlib import Path

import server.app as app


class RagQualityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        app.DATA_DIR = root
        app.DB_PATH = root / "test.db"
        app.initialize()
        with app.db() as connection:
            connection.execute(
                "INSERT INTO knowledge_documents (id, name, source_type, chunk_count, created_at, owner_user_id) VALUES (?, ?, ?, ?, ?, ?)",
                ("doc-a", "产品手册", "text", 2, app.utc_now(), "user-a"),
            )
            connection.executemany(
                "INSERT INTO knowledge_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)",
                [
                    ("doc-a", 0, "星魔 API 支持 OpenAI Chat Completions 兼容协议，模型别名是 xingmo-chat。"),
                    ("doc-a", 1, "星魔 API 支持流式 SSE 返回，合作方可以使用 Bearer Key 认证。"),
                ],
            )
            connection.execute(
                "INSERT INTO knowledge_documents (id, name, source_type, chunk_count, created_at, owner_user_id) VALUES (?, ?, ?, ?, ?, ?)",
                ("doc-b", "售后 FAQ", "text", 1, app.utc_now(), "user-b"),
            )
            connection.execute(
                "INSERT INTO knowledge_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)",
                ("doc-b", 0, "售后服务工作日 9 点到 18 点响应，紧急问题请提交工单。"),
            )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_extract_docx_text_preserves_paragraphs(self) -> None:
        document_xml = '''<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>产品定位</w:t></w:r></w:p>
    <w:p><w:r><w:t>支持 DOCX 自动提取。</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>可用于知识检索。</w:t></w:r></w:p>
  </w:body>
</w:document>'''.encode("utf-8")
        package = io.BytesIO()
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr("word/document.xml", document_xml)
        self.assertEqual(
            app.extract_docx_text(package.getvalue()),
            "产品定位\n\n支持 DOCX 自动提取。\t可用于知识检索。",
        )

    def test_extract_docx_text_rejects_invalid_file(self) -> None:
        with self.assertRaisesRegex(ValueError, "有效的 DOCX"):
            app.extract_docx_text(b"not a docx")

    def test_decode_knowledge_upload_accepts_docx_base64(self) -> None:
        package = io.BytesIO()
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr(
                "word/document.xml",
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>企业知识库测试正文</w:t></w:r></w:p></w:body></w:document>'.encode("utf-8"),
            )
        encoded = __import__("base64").b64encode(package.getvalue()).decode("ascii")
        content, source_type = app.decode_knowledge_upload({"source_type": "docx", "file_name": "test.docx", "file_base64": encoded})
        self.assertEqual(source_type, "docx")
        self.assertEqual(content, "企业知识库测试正文")

    def test_splitter_prefers_sentence_boundaries(self) -> None:
        chunks = app.split_knowledge_text("标题\n\n第一句说明产品能力。第二句说明接入方式。\n\n第三段说明售后服务。", size=24, overlap=4)
        self.assertGreaterEqual(len(chunks), 2)
        self.assertTrue(any("第一句说明产品能力。" in chunk for chunk in chunks))
        self.assertTrue(all(chunk.strip() for chunk in chunks))

    def test_retrieval_returns_full_document_for_broad_capability_question(self) -> None:
        with app.db() as connection:
            connection.execute(
                "INSERT INTO knowledge_documents (id, name, source_type, chunk_count, created_at, owner_user_id, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    "doc-capabilities",
                    "双力星商业计划书",
                    "docx",
                    4,
                    app.utc_now(),
                    "user-a",
                    "星魔支持 MaaS 模型推理服务、CaaS 异构调度、开放 API 和私有化部署。",
                ),
            )
            connection.executemany(
                "INSERT INTO knowledge_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)",
                [
                    ("doc-capabilities", 0, "模型推理服务层 MaaS，支持批量推理和标准化推理接口。"),
                    ("doc-capabilities", 1, "算力统一优化层 CaaS，支持异构资源调度。"),
                    ("doc-capabilities", 2, "开放 API 服务，支持私有化大模型部署。"),
                ],
            )
        results = app.retrieve_knowledge("介绍一下星魔可以为企业提供哪些能力", owner_user_id="user-a")
        result = next(item for item in results if item["document_id"] == "doc-capabilities")
        self.assertIn("MaaS", result["content"])
        self.assertIn("CaaS", result["content"])
        self.assertIn("私有化", result["content"])
        self.assertIn("API", result["content"])
        self.assertTrue(any(term in result["excerpt"] for term in ("模型推理服务层", "开放 API 服务")))

    def test_retrieval_is_owner_scoped_and_ranks_exact_terms(self) -> None:
        results = app.retrieve_knowledge("OpenAI 协议怎么接入？", owner_user_id="user-a")
        self.assertEqual(results[0]["name"], "产品手册")
        self.assertNotIn("售后 FAQ", {item["name"] for item in results})
        self.assertGreater(float(results[0]["score"]), 0)

    def test_admin_documents_are_available_to_everyone_and_brand_aliases_match(self) -> None:
        with app.db() as connection:
            connection.execute(
                "INSERT INTO knowledge_documents (id, name, source_type, chunk_count, created_at, owner_user_id, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("doc-admin-company", "星魔与双力星介绍", "text", 1, app.utc_now(), "user-admin", "星魔是双力星公司的智能服务品牌，提供模型推理、算力调度和企业私有化部署。"),
            )
            connection.execute(
                "INSERT INTO knowledge_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)",
                ("doc-admin-company", 0, "星魔是双力星公司的智能服务品牌，提供模型推理、算力调度和企业私有化部署。"),
            )
        normal_user_results = app.retrieve_knowledge("介绍下双力星", owner_user_id="user-b")
        guest_results = app.retrieve_knowledge("介绍下双力星", owner_user_id=None)
        self.assertIn("星魔与双力星介绍", {item["name"] for item in normal_user_results})
        self.assertIn("星魔与双力星介绍", {item["name"] for item in guest_results})

    def test_ordinary_user_documents_remain_private(self) -> None:
        results = app.retrieve_knowledge("OpenAI 协议怎么接入？", owner_user_id="user-b")
        self.assertNotIn("产品手册", {item["name"] for item in results})

    def test_global_documents_are_available_to_all_owners(self) -> None:
        with app.db() as connection:
            connection.execute(
                "INSERT INTO knowledge_documents (id, name, source_type, chunk_count, created_at, owner_user_id) VALUES (?, ?, ?, ?, ?, ?)",
                ("doc-global", "公共说明", "text", 1, app.utc_now(), None),
            )
            connection.execute(
                "INSERT INTO knowledge_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)",
                ("doc-global", 0, "公共说明包含星魔品牌与服务范围。"),
            )
        results = app.retrieve_knowledge("星魔服务范围", owner_user_id="someone-else")
        self.assertIn("公共说明", {item["name"] for item in results})


if __name__ == "__main__":
    unittest.main()
