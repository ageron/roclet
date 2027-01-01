"""Regression tests for the roc-star benchmark report checks."""
from pathlib import Path
import runpy
import unittest

verify_growth = runpy.run_path(str(Path(__file__).resolve().parents[1] / "tools/home-oracles.py"))["verify_growth"]


def sample():
    return {
        "headline": "ns",
        "instrumented": False,
        "workloads": [{
            "name": "example",
            "max_growth": {"declared": "Linear", "judged": True, "over": False},
            "cases": [
                {"size": n, "failed": False, "in_fit": True, "runs": 10,
                 "metrics": {key: {"median": 10 * n} for key in ("allocs", "alloc_bytes", "peak_live_bytes")}}
                for n in (128, 256, 512, 1024, 2048)
            ],
        }],
    }


class GrowthTests(unittest.TestCase):
    def test_complete_linear_sweep(self):
        verify_growth(sample(), {"example"})

    def test_missing_or_unjudged_data(self):
        with self.assertRaises(ValueError):
            verify_growth(sample(), {"example", "missing"})
        for field, value in (("over", True), ("declared", "Quadratic"), ("judged", False)):
            report = sample()
            report["workloads"][0]["max_growth"][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                verify_growth(report, {"example"})
        for field, value in (("failed", True), ("in_fit", False), ("runs", 0), ("size", 128)):
            report = sample()
            report["workloads"][0]["cases"][1][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                verify_growth(report, {"example"})

    def test_per_unit_drift_cannot_compound(self):
        # 10% more work per item each doubling breaches the overall 20% budget.
        for metric in ("allocs", "alloc_bytes", "peak_live_bytes"):
            report = sample()
            for i, case in enumerate(report["workloads"][0]["cases"]):
                case["metrics"][metric]["median"] *= 1.1 ** i
            with self.subTest(metric=metric), self.assertRaisesRegex(ValueError, metric):
                verify_growth(report, {"example"})

    def test_instruction_counter_catches_n_log_n(self):
        report = sample()
        report["headline"] = "instructions"
        for case in report["workloads"][0]["cases"]:
            size = case["size"]
            case["metrics"]["instructions"] = {"median": size * (size.bit_length() - 1)}
        with self.assertRaisesRegex(ValueError, "instructions"):
            verify_growth(report, {"example"})


if __name__ == "__main__":
    unittest.main()
