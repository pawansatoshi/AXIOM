import unittest
from compute.engine.knowledge_stats import describe
class StatisticsTests(unittest.TestCase):
    def test_summary(self):
        r=describe([1,2,2,3])
        self.assertEqual((r["mean"],r["median"],r["population_variance"],r["modes"]),("2","2","1/2",["2"]))
    def test_decimal(self):
        self.assertEqual(describe(["0.1","0.2"])["mean"],"3/20")
    def test_invalid(self):
        for x in [[],[True],["1e999999"],["nan"]]:
            with self.assertRaises(ValueError):
                describe(x)
