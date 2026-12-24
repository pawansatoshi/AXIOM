"""Typed deterministic tools; unknown questions are not fabricated."""
from .knowledge_math import calculate
from .knowledge_stats import describe
from .knowledge_units import convert, mechanics

def solve(kind,inputs):
    if not isinstance(inputs,dict):
        raise ValueError("inputs must be an object")
    if kind=="math":
        return calculate(inputs["expression"])
    if kind=="statistics":
        return describe(inputs["values"])
    if kind=="conversion":
        return convert(inputs["value"],inputs["source"],inputs["target"])
    if kind=="mechanics":
        return mechanics(inputs["formula"],**inputs["values"])
    return {"status":"unsupported","engine":None,"ai_used":False}

def try_question(prompt):
    import re
    if isinstance(prompt,str) and re.fullmatch(r"[0-9+*/×÷()\s-]{1,256}",prompt) and prompt.strip():
        try:
            return solve("math",{"expression":prompt.strip()})
        except (ValueError,SyntaxError,ZeroDivisionError):
            return None
    return None
