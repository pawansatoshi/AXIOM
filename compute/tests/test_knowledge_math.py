import unittest
from compute.engine.knowledge_math import calculate

class KnowledgeMathTests(unittest.TestCase):
    def test_exact(self):
        for expression,answer in [("4*888","3552"),("(2+3)/7","5/7"),("1/3+1/6","1/2"),("-2×3","-6")]:
            self.assertEqual(calculate(expression)["answer"],answer)
    def test_reject(self):
        for expression in ["open('x')","2**999999","True","[1,2]","1+"*130]:
            with self.assertRaises((ValueError,SyntaxError)):
                calculate(expression)
        with self.assertRaises(ZeroDivisionError):
            calculate("1/0")
