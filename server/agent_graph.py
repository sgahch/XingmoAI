"""LangGraph-based routing and tool orchestration for Xingmo.

The graph deliberately keeps intent classification separate from the HTTP handler.
Two routing paths coexist:

* LLM router (long-term): when a ``classify`` service is injected, a single model
  call extracts intent + slots (city / parent / date_offset / clarification) in one
  structured pass. This replaces the brittle regex heuristics for ambiguous input
  and removes the "time question misread as weather" / "stale parent fallback" bugs.
* Regex fallback: when no ``classify`` service is present (e.g. demo mode without a
  configured upstream model), the original regex classifier is used. It has been
  hardened (TIME_TERMS / _bare_location / is_followup) but remains a best-effort
  fallback, not the primary path.

Tool implementations are injected by the caller, so this module does not know
anything about SQLite, HTTP, or Open-Meteo.
"""
from __future__ import annotations

import re
from typing import Any, Callable, Literal, TypedDict

from langgraph.graph import END, START, StateGraph

Intent = Literal[
    "weather",
    "current_time",
    "nearby_cities",
    "general_chat",
    "knowledge",
    "identity",
    "clarify",
    "unknown",
]

VALID_INTENTS = {
    "weather",
    "current_time",
    "nearby_cities",
    "general_chat",
    "knowledge",
    "identity",
    "clarify",
    "unknown",
}


class AgentState(TypedDict, total=False):
    question: str
    history: list[dict[str, Any]]
    mode: str
    timezone_name: str
    explicit_location: str
    intent: Intent
    location: str | None
    parent_location: str | None
    date_offset: int
    time_info: dict[str, Any] | None
    weather_info: dict[str, Any] | None
    weather_error: str | None
    nearby_info: list[str] | None
    clarification: str | None
    sources: list[dict[str, Any]]
    answer: str | None
    answer_ready: bool
    services: dict[str, Callable[..., Any]]


WEATHER_TERMS = re.compile(
    r"天气|下雨|降雨|温度|气温|冷不冷|热不热|带伞|预报|weather|rain|temperature",
    re.IGNORECASE,
)
# FIX-A: 补上“几年几月 / 几月几号 / 几月几日”等时间模式，避免时间问句被漏掉而误判为天气
TIME_TERMS = re.compile(
    r"(?:现在|当前|此刻|目前)(?:是)?(?:几|什么)点|现在时间|当前时间|几点了|"
    r"今天几号|今天星期几|今天周几|什么日期|"
    r"现在是几年几月|几年几月|几月几号|几月几日|现在是几月|"
    r"what time is it|current time|today(?:'s)? date|what (?:year|month) is it",
    re.IGNORECASE,
)
IDENTITY_TERMS = re.compile(
    r"你是谁|您是谁|你是什么|你叫啥|你叫什么|你是干什么的|你能做什么|你会什么|"
    r"what are you|who are you|what can you do",
    re.IGNORECASE,
)
NEARBY_TERMS = re.compile(r"周围|周边|附近|边上|临近", re.IGNORECASE)
KNOWN_CITIES = (
    "北京", "上海", "广州", "深圳", "杭州", "南京", "苏州", "成都", "重庆", "武汉", "西安", "长沙",
    "郑州", "天津", "青岛", "厦门", "福州", "济南", "合肥", "昆明", "贵阳", "南宁", "海口", "三亚",
    "哈尔滨", "长春", "沈阳", "大连", "石家庄", "太原", "呼和浩特", "乌鲁木齐", "拉萨", "香港", "澳门",
    "纽约", "洛杉矶", "旧金山", "西雅图", "伦敦", "巴黎", "东京", "新加坡", "首尔",
)
STOP_WORDS = {"天气", "天气呢", "怎么样", "如何", "可以吗", "谢谢", "好的", "你好", "继续", "那呢"}


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return " ".join(str(item.get("text", "")) for item in value if isinstance(item, dict))
    return str(value or "")


def _compact(value: str) -> str:
    return re.sub(r"\s+", "", value or "")


def find_location(question: str) -> str | None:
    compact = _compact(question)
    area = re.search(r"([\u4e00-\u9fff]{2,12}(?:区|县|旗|镇|乡))", compact)
    if area:
        return area.group(1)
    for city in sorted(KNOWN_CITIES, key=len, reverse=True):
        if city in compact:
            return city
    return None


def _bare_location(question: str) -> str | None:
    compact = _compact(question)
    candidate = re.sub(r"(?:天气|呢|吗|呀|啊|如何|怎么样)+$", "", compact)
    if candidate in STOP_WORDS:
        return None
    # FIX-B: 仅 2~4 个纯汉字、且不含疑问词才算地点；整句问句（如“现在是几年几月”）一律不算
    if not re.fullmatch(r"[\u4e00-\u9fff]{2,4}", candidate):
        return None
    if re.search(r"[几什么怎么哪谁]", candidate):
        return None
    return candidate


def _weather_context(history: list[dict[str, Any]]) -> bool:
    # Only user turns establish task context.  An assistant answer mentioning
    # weather must not make an unrelated user question inherit that task.
    return any(WEATHER_TERMS.search(_text(item.get("content", ""))) for item in history if item.get("role") == "user")


def _latest_weather_location(history: list[dict[str, Any]]) -> str | None:
    for item in reversed(history):
        if item.get("role") != "user":
            continue
        candidate = find_location(_text(item.get("content", "")))
        if candidate:
            return candidate
    return None


def _day_offset(question: str) -> int:
    lowered = question.lower()
    if "后天" in question or "day after tomorrow" in lowered:
        return 2
    if "明天" in question or "tomorrow" in lowered:
        return 1
    return 0


def classify_intent(state: AgentState) -> dict[str, Any]:
    """Regex fallback classifier (used only when no LLM router service is injected)."""
    question = state["question"].strip()
    mode = state.get("mode", "smart")
    history = state.get("history", [])
    if mode == "knowledge":
        return {"intent": "knowledge"}
    if IDENTITY_TERMS.search(question):
        return {"intent": "identity"}
    if TIME_TERMS.search(question):
        return {"intent": "current_time"}
    # Nearby-cities is deterministic enough to recognise even without the LLM router.
    if NEARBY_TERMS.search(question):
        return {"intent": "nearby_cities"}
    current_location = find_location(question)
    bare_location = _bare_location(question)
    has_context = _weather_context(history)
    # FIX-C: 追问必须带明确天气线索（呢/吗/天气），否则不继承历史天气上下文
    is_followup = bool(
        has_context
        and (current_location or bare_location)
        and re.search(r"(?:呢|吗|天气|怎样|如何)$", _compact(question))
    )
    # A bare district name (for example, “雁塔”) is a valid continuation of a
    # previous weather query and should inherit only the previous city as its
    # parent.  Keep this limited to an existing weather context so ordinary
    # short questions are not turned into weather requests.
    is_bare_weather_location = bool(has_context and bare_location and not current_location)
    if WEATHER_TERMS.search(question) or is_followup or is_bare_weather_location:
        return {"intent": "weather"}
    return {"intent": "general_chat"}


def classify_node(state: AgentState) -> dict[str, Any]:
    """Dispatch to the LLM router when configured, otherwise use the regex fallback."""
    svc = state.get("services", {}).get("classify")
    if svc:
        try:
            result = svc(state) or {}
        except Exception:
            result = {}
        if not isinstance(result, dict):
            return classify_intent(state)
        intent = result.get("intent")
        if intent not in VALID_INTENTS:
            return classify_intent(state)
        if result.get("needs_clarification"):
            return {
                "intent": "clarify",
                "clarification": str(result.get("clarification") or "请补充城市或地区。"),
            }
        out: dict[str, Any] = {"intent": intent}
        location = result.get("location")
        if isinstance(location, str) and location.strip():
            out["location"] = location.strip()[:32]
        parent_location = result.get("parent_location")
        if isinstance(parent_location, str) and parent_location.strip():
            out["parent_location"] = parent_location.strip()[:32]
        date_offset = result.get("date_offset", 0)
        if isinstance(date_offset, int) and not isinstance(date_offset, bool) and date_offset in (0, 1, 2):
            out["date_offset"] = date_offset
        return out
    return classify_intent(state)


def resolve_weather_location(state: AgentState) -> dict[str, Any]:
    intent = state.get("intent")
    # Only weather / nearby intents need a location.  For any other intent
    # there is nothing to resolve, so return empty slots instead of inheriting
    # a historical weather location.  This is the resolver-level guard for the
    # "现在是几年几月" -> 误继承上海天气 -> 回显旧结果 bug.
    if intent not in ("weather", "nearby_cities"):
        return {"location": None, "parent_location": None, "date_offset": 0}
    explicit = str(state.get("explicit_location") or "").strip()
    # LLM router already extracted slots -> trust them (fixes the legacy bugs).
    llm_loc = state.get("location")
    llm_parent = state.get("parent_location")
    llm_offset = state.get("date_offset", 0)
    if intent in ("weather", "nearby_cities") and llm_loc:
        parent = None if llm_loc in KNOWN_CITIES else llm_parent
        return {"location": llm_loc, "parent_location": parent, "date_offset": int(llm_offset or 0)}

    # ---- regex fallback (only when no LLM router) ----
    question = state["question"]
    history = state.get("history", [])
    location = find_location(question) or (explicit if explicit else None)
    bare = _bare_location(question)
    if not location and bare and _weather_context(history):
        location = bare
    if not location and _weather_context(history):
        location = _latest_weather_location(history)
    parent = None
    if location and bare and location == bare:
        parent = _latest_weather_location(history)
    # A new explicit city is a complete context switch.  Never retain an old
    # district/city as its parent for a new city such as “那上海呢”.
    if location and location in KNOWN_CITIES:
        parent = None
    return {"location": location, "parent_location": parent, "date_offset": _day_offset(question)}


def time_tool(state: AgentState) -> dict[str, Any]:
    callback = state.get("services", {}).get("current_time")
    if not callback:
        return {"time_info": None, "weather_error": "当前时间工具未配置。"}
    try:
        return {"time_info": callback(state.get("timezone_name"))}
    except Exception:
        return {"time_info": None, "weather_error": "暂时无法读取当前时间，请稍后再试。"}


def weather_tool(state: AgentState) -> dict[str, Any]:
    location = state.get("location")
    if not location:
        return {"weather_error": "请告诉我想查询哪个城市或地区的天气。"}
    callback = state.get("services", {}).get("get_weather")
    if not callback:
        return {"weather_error": "天气工具未配置。"}
    try:
        return {"weather_info": callback(location, state.get("date_offset", 0), state.get("parent_location"))}
    except Exception as error:
        # Preserve an actionable ambiguity prompt, but keep provider/network
        # details out of the user-facing response.
        if error.__class__.__name__ == "WeatherLocationAmbiguousError":
            return {"weather_error": str(error)}
        logger = state.get("services", {}).get("log_error")
        if logger:
            logger(f"Weather tool error for {location}: {error}")
        return {"weather_error": "天气服务暂时不可用，暂时无法可靠获取天气信息，请稍后再试。"}


def nearby_tool(state: AgentState) -> dict[str, Any]:
    city = state.get("location") or find_location(state["question"])
    if not city:
        return {"nearby_info": None, "clarification": "请问你想查哪个城市周边的城市？"}
    svc = state.get("services", {}).get("nearby_cities")
    if not svc:
        return {"nearby_info": None, "weather_error": "周边城市工具未配置。"}
    try:
        result = svc(city, state.get("parent_location"))
        if not result:
            return {"nearby_info": None, "weather_error": f"暂时查不到「{city}」周边的城市信息。"}
        return {"nearby_info": result}
    except Exception as error:
        logger = state.get("services", {}).get("log_error")
        if logger:
            logger(f"Nearby tool error for {city}: {error}")
        return {"nearby_info": None, "weather_error": "暂时无法获取周边城市信息，请稍后再试。"}


def knowledge_tool(state: AgentState) -> dict[str, Any]:
    callback = state.get("services", {}).get("retrieve_knowledge")
    if not callback:
        return {"sources": []}
    try:
        return {"sources": callback(state["question"]) or []}
    except Exception:
        return {"sources": []}


def identity_tool(_: AgentState) -> dict[str, Any]:
    return {"answer": "我是星魔 AI。有什么我可以帮你？"}


def answer_node(state: AgentState) -> dict[str, Any]:
    return {"answer_ready": True}


def _route_after_classify(state: AgentState) -> str:
    intent = state.get("intent", "general_chat")
    if intent in ("weather", "nearby_cities"):
        return intent
    if intent == "clarify":
        return intent
    return intent if intent in {"current_time", "knowledge", "identity", "general_chat", "unknown"} else "answer"


def _route_after_resolve(state: AgentState) -> str:
    if state.get("intent") == "nearby_cities":
        return "nearby_tool" if state.get("location") else "answer"
    return "weather_tool" if state.get("location") else "answer"


def build_agent_graph():
    graph = StateGraph(AgentState)
    graph.add_node("classify_intent", classify_node)
    graph.add_node("resolve_weather_location", resolve_weather_location)
    graph.add_node("time_tool", time_tool)
    graph.add_node("weather_tool", weather_tool)
    graph.add_node("nearby_tool", nearby_tool)
    graph.add_node("knowledge_tool", knowledge_tool)
    graph.add_node("identity_tool", identity_tool)
    graph.add_node("answer", answer_node)
    graph.add_edge(START, "classify_intent")
    graph.add_conditional_edges(
        "classify_intent",
        _route_after_classify,
        {
            "weather": "resolve_weather_location",
            "nearby_cities": "resolve_weather_location",
            "current_time": "time_tool",
            "knowledge": "knowledge_tool",
            "identity": "identity_tool",
            # Smart Chat can incorporate enterprise knowledge when a relevant
            # source exists, while answer generation still falls back normally
            # when retrieval has no match.
            "general_chat": "knowledge_tool",
            "clarify": "answer",
            "unknown": "answer",
        },
    )
    graph.add_conditional_edges(
        "resolve_weather_location",
        _route_after_resolve,
        {"weather_tool": "weather_tool", "nearby_tool": "nearby_tool", "answer": "answer"},
    )
    graph.add_edge("time_tool", "answer")
    graph.add_edge("weather_tool", "answer")
    graph.add_edge("nearby_tool", "answer")
    graph.add_edge("knowledge_tool", "answer")
    graph.add_edge("identity_tool", "answer")
    graph.add_edge("answer", END)
    return graph.compile()


_AGENT_GRAPH = build_agent_graph()


def run_agent_graph(
    question: str,
    history: list[dict[str, Any]] | None = None,
    *,
    mode: str = "smart",
    timezone_name: str = "Asia/Shanghai",
    explicit_location: str = "",
    services: dict[str, Callable[..., Any]] | None = None,
) -> AgentState:
    state: AgentState = {
        "question": question,
        "history": history or [],
        "mode": mode,
        "timezone_name": timezone_name,
        "explicit_location": explicit_location,
        "services": services or {},
    }
    return _AGENT_GRAPH.invoke(state)
