"""Exact bounded arithmetic without model inference or arbitrary code execution."""
import ast
import operator
from fractions import Fraction

OPS={ast.Add:operator.add,ast.Sub:operator.sub,ast.Mult:operator.mul,ast.Div:operator.truediv}
def calculate(expression):
    if not isinstance(expression,str) or len(expression)>256:
        raise ValueError("expression too long")
    tree=ast.parse(expression.replace("×","*").replace("÷","/"),mode="eval")
    if sum(1 for _ in ast.walk(tree))>64:
        raise ValueError("expression too complex")
    def visit(node):
        if isinstance(node,ast.Constant) and type(node.value) is int and abs(node.value)<10**30:
            return Fraction(node.value)
        if isinstance(node,ast.UnaryOp) and type(node.op) in (ast.UAdd,ast.USub):
            value=visit(node.operand)
            return value if isinstance(node.op,ast.UAdd) else -value
        if isinstance(node,ast.BinOp) and type(node.op) in OPS:
            value=OPS[type(node.op)](visit(node.left),visit(node.right))
            if max(value.numerator.bit_length(),value.denominator.bit_length())>4096:
                raise ValueError("result too large")
            return value
        raise ValueError("unsupported expression")
    return {"engine":"exact-arithmetic","answer":str(visit(tree.body)),"ai_used":False}
