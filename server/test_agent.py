from __future__ import annotations

import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import server.app as app
from server.agent_graph import run_agent_graph


class AgentContextTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        app.DATA_DIR = root
        app.DB_PATH = root / "test.db"
        app.initialize()
        self.user_id = "user-test"
        with app.db() as connection:
            connection.execute(
                "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
                (self.user_id, "agent-test", "test", app.utc_now()),
            )
            connection.execute(
                "INSERT INTO conversations (id, title, created_at, updated_at, owner_user_id) VALUES (?, ?, ?, ?, ?)",
                ("conv-test", "上下文测试", app.utc_now(), app.utc_now(), self.user_id),
            )
            connection.executemany(
                "INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
                [
                    ("conv-test", "user", "我叫小王，人在上海。", app.utc_now()),
                    ("conv-test", "assistant", "你好，小王。", app.utc_now()),
                ],
            )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_history_is_loaded_oldest_first_and_scoped_to_user(self) -> None:
        history = app.load_persisted_chat_history("conv-test", self.user_id)
        self.assertEqual([item["role"] for item in history], ["user", "assistant"])
        self.assertIn("小王", history[0]["content"])
        self.assertEqual(app.load_persisted_chat_history("conv-test", "other-user"), [])

    def test_time_answer_uses_requested_timezone(self) -> None:
        payload = app.current_time_payload("America/New_York")
        self.assertEqual(payload["timezone"], "America/New_York")
        self.assertRegex(payload["formatted"], r"^\d{4}年\d{2}月\d{2}日 \d{2}:\d{2}:\d{2}$")
        self.assertTrue(app.asks_about_current_time("纽约现在几点？"))
        self.assertFalse(app.asks_about_current_time("上海明天天气怎么样？"))

    def test_weather_intent_reuses_city_from_history(self) -> None:
        self.assertTrue(app.asks_about_weather("那里明天下雨吗？"))
        self.assertEqual(app.find_city_in_text("我下周去北京出差"), "北京")
        self.assertEqual(app.find_city_in_text("上海明天冷不冷"), "上海")


    def test_langgraph_does_not_leak_weather_intent_into_general_question(self) -> None:
        history = [
            {"role": "user", "content": "西安天气怎么样"},
            {"role": "assistant", "content": "西安今天阴。"},
        ]
        result = run_agent_graph("如何做西红柿炒鸡蛋", history)
        self.assertEqual(result["intent"], "general_chat")
        self.assertIsNone(result.get("weather_info"))

    def test_smart_chat_retrieves_knowledge_sources(self) -> None:
        source = {"name": "双力星介绍", "document_id": "doc-company", "chunk_index": 0, "score": 1.0}
        result = run_agent_graph(
            "介绍下双力星",
            mode="smart",
            services={"retrieve_knowledge": lambda question: [source]},
        )
        self.assertEqual(result["intent"], "general_chat")
        self.assertEqual(result["sources"], [source])

    def test_langgraph_identity_is_not_weather(self) -> None:
        result = run_agent_graph("你是谁啊", [{"role": "user", "content": "上海天气怎么样"}])
        self.assertEqual(result["intent"], "identity")
        self.assertEqual(result["answer"], "我是星魔 AI。有什么我可以帮你？")
        self.assertIsNone(result.get("weather_info"))

    def test_langgraph_new_city_clears_old_parent_location(self) -> None:
        result = run_agent_graph(
            "那上海呢",
            [
                {"role": "user", "content": "临潼区呢"},
                {"role": "assistant", "content": "临潼区今天阴。"},
                {"role": "user", "content": "今天西安天气怎么样"},
            ],
            services={"get_weather": lambda location, day_offset, parent: {
                "location": location, "parent": parent
            }},
        )
        self.assertEqual(result["intent"], "weather")
        self.assertEqual(result["location"], "上海")
        self.assertIsNone(result["parent_location"])
        self.assertEqual(result["weather_info"]["parent"], None)

    def test_langgraph_bare_district_inherits_weather_city_only(self) -> None:
        result = run_agent_graph(
            "雁塔",
            [{"role": "user", "content": "西安天气怎么样"}],
            services={"get_weather": lambda location, day_offset, parent: {
                "location": location, "parent": parent
            }},
        )
        self.assertEqual(result["intent"], "weather")
        self.assertEqual(result["location"], "雁塔")
        self.assertEqual(result["parent_location"], "西安")

    def test_upstream_request_includes_history_and_current_turn(self) -> None:
        class FakeResponse:
            pass

        messages = [
            {"role": "user", "content": "我叫小王。"},
            {"role": "assistant", "content": "你好，小王。"},
            {"role": "user", "content": "我叫什么？"},
        ]
        config = {
            "protocol": "openai",
            "base_url": "https://model.example/v1",
            "api_key": "test-key",
            "model": "test-model",
        }
        with patch.object(app, "urlopen", return_value=FakeResponse()) as mocked_urlopen:
            response, protocol = app.upstream_request(
                messages,
                context="当前服务端时间：2026年10月5日 12:00:00（Asia/Shanghai）。",
                stream=True,
                config=config,
            )

        self.assertIsInstance(response, FakeResponse)
        self.assertEqual(protocol, "openai")
        request = mocked_urlopen.call_args.args[0]
        body = json.loads(request.data.decode("utf-8"))
        self.assertEqual(
            [(item["role"], item["content"]) for item in body["messages"][1:]],
            [("user", "我叫小王。"), ("assistant", "你好，小王。"), ("user", "我叫什么？")],
        )
        self.assertIn("当前服务端时间", body["messages"][0]["content"])
        self.assertIn("必须结合当前会话历史", body["messages"][0]["content"])

    def test_anthropic_tool_request_uses_native_shape(self) -> None:
        class FakeResponse:
            pass

        tool = {
            "type": "function",
            "function": {
                "name": "route_query",
                "description": "route a user query",
                "parameters": {"type": "object", "properties": {"intent": {"type": "string"}}},
            },
        }
        config = {
            "protocol": "anthropic",
            "base_url": "https://model.example",
            "api_key": "test-key",
            "model": "test-model",
        }
        with patch.object(app, "urlopen", return_value=FakeResponse()) as mocked_urlopen:
            app.upstream_request(
                [{"role": "user", "content": "上海天气"}],
                stream=False,
                config=config,
                tools=[tool],
                tool_choice={"type": "function", "function": {"name": "route_query"}},
            )
        request = mocked_urlopen.call_args.args[0]
        body = json.loads(request.data.decode("utf-8"))
        self.assertEqual(body["tools"][0]["name"], "route_query")
        self.assertEqual(body["tools"][0]["input_schema"], tool["function"]["parameters"])
        self.assertEqual(body["tool_choice"], {"type": "tool", "name": "route_query"})

    def test_llm_classifier_reads_anthropic_tool_use_block(self) -> None:
        response = {
            "content": [
                {"type": "text", "text": "structured result"},
                {"type": "tool_use", "name": "route_query", "input": {"intent": "current_time"}},
            ]
        }
        config = {"protocol": "anthropic", "base_url": "https://model.example", "api_key": "test-key", "model": "test-model"}
        with patch.object(app, "upstream_request", return_value=(response, "anthropic")):
            result = app.llm_classify_via_upstream({"question": "现在几点", "history": []}, config)
        self.assertEqual(result, {"intent": "current_time"})

    def test_demo_answer_acknowledges_previous_turn(self) -> None:
        answer = app.simulated_answer(
            "我叫什么？",
            history=[{"role": "user", "content": "我叫小王。"}],
        )
        self.assertIn("我接着你上一轮", answer)
        self.assertIn("我叫小王", answer)

    def test_district_follow_up_is_weather_intent(self) -> None:
        self.assertEqual(app.find_weather_location("雁塔区呢"), "雁塔区")
        self.assertTrue(app.asks_about_weather("雁塔区呢", [{"role": "user", "content": "今天西安天气咋样"}]))
        self.assertEqual(
            app.find_weather_followup_location("雁塔", [{"role": "user", "content": "今天西安天气咋样"}]),
            "雁塔",
        )

    def test_ambiguous_district_is_not_silently_mapped(self) -> None:
        with patch.object(
            app,
            "fetch_json",
            return_value={"results": [
                {"name": "雁塔", "latitude": 34.2, "longitude": 108.9, "admin2": "西安市"},
                {"name": "雁塔", "latitude": 36.2, "longitude": 115.6, "admin2": "霍州市"},
            ]},
        ):
            with self.assertRaises(app.WeatherLocationAmbiguousError):
                app.get_weather("雁塔区")

    def test_followup_district_is_constrained_to_previous_city(self) -> None:
        def fake_fetch(url: str, timeout: float = app.WEATHER_TIMEOUT_SECONDS) -> dict:
            if "name=%E9%9B%81%E5%A1%94" in url:
                return {"results": [
                    {"name": "雁塔", "latitude": 36.2, "longitude": 115.6, "admin2": "霍州市"},
                    {"name": "雁塔", "latitude": 34.2, "longitude": 108.9, "admin2": "西安市"},
                ]}
            return {"timezone": "Asia/Shanghai", "daily": {
                "time": ["2026-10-06"], "weather_code": [3],
                "temperature_2m_min": [10], "temperature_2m_max": [24],
                "precipitation_probability_max": [0],
            }, "current": {}}

        with patch.object(app, "fetch_json", side_effect=fake_fetch):
            weather = app.get_weather("雁塔", parent_location="西安")
        self.assertEqual(weather["resolved_location"], "雁塔")
        self.assertEqual(weather["location_precision"], "exact")

    def test_weather_answer_rounds_machine_precision_and_discloses_fallback(self) -> None:
        answer = app.format_weather_answer({
            "location": "雁塔区",
            "location_note": "暂未找到雁塔区的独立预报，以下按西安市级预报提供参考。",
            "day_label": "今天",
            "condition": "阴",
            "temperature_min": 9.9,
            "temperature_max": 23.7,
            "rain_probability": 0,
            "source": "Open-Meteo",
        })
        self.assertIn("10～24℃", answer)
        self.assertIn("暂未找到雁塔区的独立预报", answer)

    def test_date_answer_does_not_show_clock_time(self) -> None:
        answer = app.format_time_answer(app.current_time_payload("Asia/Shanghai"), "今天几号")
        self.assertIn("今天是", answer)
        self.assertNotRegex(answer, r"\d{2}:\d{2}:\d{2}")

    def test_capability_and_date_question_answers_both_intents(self) -> None:
        answer = app.format_time_answer(
            {**app.current_time_payload("Asia/Shanghai"), "date": "2026-10-06", "weekday": "星期二"},
            "你能为我做些什么？比如今天的天气是什么，今天几号",
        )
        self.assertIn("今天是 2026年10月6日，星期二", answer)
        self.assertIn("我可以帮你查日期和时间、天气", answer)
        self.assertIn("告诉我城市或地区", answer)

    def test_knowledge_mode_reports_no_hit_instead_of_general_answer(self) -> None:
        answer = app.simulated_answer("公司的报销制度是什么？", history=[], knowledge_mode=True)
        self.assertIn("知识库中暂未找到", answer)

    def test_guest_and_regular_user_inherit_admin_channel_config(self) -> None:
        with app.db() as connection:
            connection.execute(
                """UPDATE user_settings
                      SET upstream_mode = 'custom',
                          upstream_protocol = 'openai',
                          upstream_base_url = 'https://admin.example/v1',
                          upstream_api_key = 'sk-admin-secret',
                          upstream_model = 'gpt-4o-mini',
                          expose_real_models = 1
                    WHERE user_id = 'user-admin'"""
            )
            connection.execute(
                """INSERT INTO user_settings (user_id, upstream_mode, upstream_protocol, upstream_base_url, upstream_api_key, upstream_model, expose_real_models)
                   VALUES (?, 'demo', 'openai', '', '', '', 0)""",
                (self.user_id,),
            )

        guest_cfg = app.upstream_config(None)
        self.assertEqual(guest_cfg["mode"], "custom")
        self.assertEqual(guest_cfg["base_url"], "https://admin.example/v1")
        self.assertEqual(guest_cfg["api_key"], "sk-admin-secret")
        self.assertEqual(guest_cfg["model"], "gpt-4o-mini")
        self.assertFalse(guest_cfg["expose_real_models"])
        self.assertEqual(guest_cfg["source"], "global")

        regular_cfg = app.upstream_config(self.user_id)
        self.assertEqual(regular_cfg["mode"], "custom")
        self.assertEqual(regular_cfg["model"], "gpt-4o-mini")
        self.assertEqual(regular_cfg["source"], "global")

        admin_cfg = app.upstream_config("user-admin")
        self.assertTrue(admin_cfg["expose_real_models"])
        self.assertEqual(admin_cfg["source"], "account")

    def test_guest_chat_uses_admin_knowledge_and_upstream_model(self) -> None:
        with app.db() as connection:
            connection.execute(
                """UPDATE user_settings
                      SET upstream_mode = 'custom',
                          upstream_protocol = 'openai',
                          upstream_base_url = 'https://admin.example/v1',
                          upstream_api_key = 'sk-admin-secret',
                          upstream_model = 'gpt-4o-mini'
                    WHERE user_id = 'user-admin'"""
            )
            connection.execute(
                "INSERT INTO knowledge_documents (id, name, source_type, chunk_count, created_at, owner_user_id, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("doc-admin-kb", "星魔能力介绍", "text", 1, app.utc_now(), "user-admin", "星魔支持算力调度与私有化大模型部署。"),
            )
            connection.execute(
                "INSERT INTO knowledge_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)",
                ("doc-admin-kb", 0, "星魔支持算力调度与私有化大模型部署。"),
            )

        captured: dict[str, object] = {}

        def fake_upstream_deltas(messages, context="", config=None):
            captured["context"] = context
            captured["config"] = config
            yield "星魔支持算力调度与私有化大模型部署 [S1]。"

        class FakeHandler(app.StarDevilHandler):
            def __init__(self):
                self.headers = {}
                self.path = "/api/chat"
                self.wfile = __import__("io").BytesIO()
                self.close_connection = False

            def send_response(self, code, message=None):
                captured["status"] = code

            def send_header(self, keyword, value):
                pass

            def end_headers(self):
                pass

        handler = FakeHandler()
        with patch.object(app, "llm_classify_via_upstream", return_value={"intent": "knowledge"}), \
             patch.object(app, "upstream_deltas", side_effect=fake_upstream_deltas):
            handler.chat({"message": "介绍一下星魔可以为企业提供哪些能力", "mode": "smart"})

        output = handler.wfile.getvalue().decode("utf-8")
        self.assertEqual(captured["config"]["model"], "gpt-4o-mini")
        self.assertIn("星魔能力介绍", captured["context"])
        self.assertIn("星魔支持算力调度与私有化大模型部署 [S1]。", output)
        self.assertNotIn("以上回答仅基于当前已导入的企业资料", output)


if __name__ == "__main__":
    unittest.main()
