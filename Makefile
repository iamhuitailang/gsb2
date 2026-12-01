.PHONY: help run verify verify-heavy compile check clean

PYTHON ?= python3
ROUNDS ?= 6

help:
	@echo "make run          启动模板发布服务 (127.0.0.1:8765, data/esl_template.db)"
	@echo "make verify       运行可重复端到端核对 (默认 $(ROUNDS) 轮竞态)"
	@echo "make verify-heavy 运行 12 轮竞态核对"
	@echo "make compile      仅做 Python 语法编译检查"
	@echo "make clean        删除 .verify 运行目录与 __pycache__"

run:
	./scripts/run.sh

verify:
	$(PYTHON) scripts/verify_flow.py --rounds $(ROUNDS)

verify-heavy:
	$(PYTHON) scripts/verify_flow.py --rounds 12

compile:
	$(PYTHON) -m py_compile esl_publish/*.py scripts/verify_flow.py

clean:
	rm -rf .verify esl_publish/__pycache__ __pycache__
