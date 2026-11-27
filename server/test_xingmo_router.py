"""节点级单测：验证 LLM 路由 + 正则兜底 + nearby_cities 意图。

在本沙箱（无 langgraph）自动注入最小桩；真实环境有 langgraph 时不会注入，直接跑真实图。
运行：python test_xingmo_router.py
"""
import sys
import types

# 仅当真实 langgraph 不可用时注入最小桩，便于节点级单测（不执行整图 invoke）。
try:
    import langgraph  # noqa: F401
except Exception:  # pragma: no cover - 仅沙箱
    lang = types.ModuleType("langgraph")
    graph_mod = types.ModuleType("langgraph.graph")

    class StateGraph:
        def __init__(self, *a, **k):
            self.nodes = {}
            self.edges = []
            self.cond = []

        def add_node(self, n, f):
            self.nodes[n] = f
            return self

        def add_edge(self, s, e):
            self.edges.append((s, e))
            return self

        def add_conditional_edges(self, s, fn, mapping):
            self.cond.append((s, fn, mapping))
            return self

        def compile(self):
            return self

    END = START = "__end__"
    graph_mod.END = END
    graph_mod.START = START
    graph_mod.StateGraph = StateGraph
    lang.graph = graph_mod
    sys.modules["langgraph"] = lang
    sys.modules["langgraph.graph"] = graph_mod

import agent_graph as ag


def fake_time(tz=None):
    return {"formatted": "2026-10-07 11:30", "weekday": "周三", "timezone": "Asia/Shanghai"}


def fake_weather(loc, off=0, parent=None):
    return {"location": loc, "resolved_location": loc, "condition": "晴",
            "temperature_min": 18, "temperature_max": 25}


def fake_nearby(city, parent=None):
    return ["苏州", "杭州", "南京"] if city == "上海" else ["A", "B"]


def make_state(question, history=None, services=None, **kw):
    st = {
        "question": question,
        "history": history or [],
        "mode": "smart",
        "timezone_name": "Asia/Shanghai",
        "explicit_location": "",
        "services": services or {},
    }
    st.update(kw)
    return st


def llm_service(intent, location=None, parent=None, offset=0, clarify=False):
    def svc(state):
        out = {"intent": intent}
        if location:
            out["location"] = location
        if parent:
            out["parent_location"] = parent
        if offset:
            out["date_offset"] = offset
        if clarify:
            out["needs_clarification"] = True
            out["clarification"] = "请补充城市"
        return out
    return svc


def test_llm_router_time_not_weather():
    st = make_state("现在是几年几月", services={"classify": llm_service("current_time")})
    out = ag.classify_node(st)
    assert out["intent"] == "current_time", out


def test_llm_router_time_no_echo():
    hist = [{"role": "user", "content": "上海天气怎么样"}]
    st = make_state("现在是几年几月", history=hist, services={"classify": llm_service("current_time")})
    out = ag.classify_node(st)
    assert out["intent"] == "current_time"
    rs = ag.resolve_weather_location({**st, "intent": "current_time"})
    assert rs["location"] is None


def test_llm_router_weather_slot():
    st = make_state("上海天气", services={"classify": llm_service("weather", location="上海")})
    out = ag.classify_node(st)
    assert out["intent"] == "weather" and out["location"] == "上海"
    rs = ag.resolve_weather_location({**st, "intent": "weather", "location": "上海"})
    assert rs["location"] == "上海" and rs["parent_location"] is None


def test_invalid_llm_intent_falls_back_safely():
    st = make_state("上海天气", services={"classify": llm_service("not-a-real-intent", location="上海")})
    out = ag.classify_node(st)
    assert out["intent"] == "weather", out


def test_llm_clarification_wins_over_tool_intent():
    st = make_state("天气怎么样", services={"classify": llm_service("weather", clarify=True)})
    out = ag.classify_node(st)
    assert out["intent"] == "clarify", out
    assert out["clarification"] == "请补充城市", out


def test_regex_fallback_time_fix():
    # FIX-A：无 LLM 时，正则也应识别“现在是几年几月”
    hist = [{"role": "user", "content": "上海天气怎么样"}]
    out = ag.classify_intent({"question": "现在是几年几月", "history": hist, "mode": "smart"})
    assert out["intent"] == "current_time", out


def test_regex_fallback_nearby_fix():
    # 症状1：正则兜底也能把“上海周围有什么城市”判为 nearby_cities
    out = ag.classify_intent({"question": "上海周围有什么城市", "history": [], "mode": "smart"})
    assert out["intent"] == "nearby_cities", out


def test_regex_weather_followups_keep_context():
    history = [{"role": "user", "content": "西安天气怎么样"}]
    out = ag.classify_intent({"question": "那上海呢", "history": history, "mode": "smart"})
    assert out["intent"] == "weather", out
    out = ag.classify_intent({"question": "雁塔", "history": history, "mode": "smart"})
    assert out["intent"] == "weather", out


def test_nearby_tool():
    st = make_state("上海周围有什么城市", services={"nearby_cities": fake_nearby, "log_error": print})
    st["intent"] = "nearby_cities"
    st["location"] = "上海"
    out = ag.nearby_tool(st)
    assert out["nearby_info"] == ["苏州", "杭州", "南京"], out


def test_routing_maps():
    assert ag._route_after_classify({"intent": "weather"}) == "weather"
    assert ag._route_after_classify({"intent": "nearby_cities"}) == "nearby_cities"
    assert ag._route_after_classify({"intent": "clarify"}) == "clarify"
    assert ag._route_after_resolve({"intent": "nearby_cities", "location": "上海"}) == "nearby_tool"
    assert ag._route_after_resolve({"intent": "nearby_cities", "location": None}) == "answer"
    assert ag._route_after_resolve({"intent": "weather", "location": None}) == "answer"


if __name__ == "__main__":
    test_llm_router_time_not_weather()
    test_llm_router_time_no_echo()
    test_llm_router_weather_slot()
    test_invalid_llm_intent_falls_back_safely()
    test_llm_clarification_wins_over_tool_intent()
    test_regex_fallback_time_fix()
    test_regex_fallback_nearby_fix()
    test_regex_weather_followups_keep_context()
    test_nearby_tool()
    test_routing_maps()
    print("ALL TESTS PASSED")
