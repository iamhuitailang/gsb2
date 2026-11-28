#!/usr/bin/env python3
"""测试入口，隔离模式下运行：python3 -I run_tests.py [-v]"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if __name__ == "__main__":
    loader = unittest.TestLoader()
    suite = loader.discover(start_dir="tests", top_level_dir=os.getcwd())
    result = unittest.TextTestRunner(verbosity=2 if "-v" in sys.argv else 1).run(suite)
    raise SystemExit(0 if result.wasSuccessful() else 1)
