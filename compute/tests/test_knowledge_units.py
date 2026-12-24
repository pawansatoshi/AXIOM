import unittest
from compute.engine.knowledge_units import convert,mechanics
class UnitsTests(unittest.TestCase):
    def test_conversion(self):
        self.assertEqual(convert(36,"km/h","m/s")["answer"],"10")
        self.assertEqual(convert(1,"in","cm")["answer"],"127/50")
        with self.assertRaises(ValueError):
            convert(1,"kg","m")
    def test_mechanics(self):
        self.assertEqual(mechanics("force",mass=2,acceleration=3)["answer"],"6")
        self.assertEqual(mechanics("kinetic_energy",mass=2,speed=3)["answer"],"9")
        with self.assertRaises(ZeroDivisionError):
            mechanics("speed",distance=1,time=0)
