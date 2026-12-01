.PHONY: run test accept help clean

PYTHON ?= python3
PORT ?= 18080

help:
	@echo "make run      启动编号服务 (http://127.0.0.1:$(PORT), 库 data/numbers.db)"
	@echo "make test     运行存储层单元测试"
	@echo "make accept   运行本机端到端验收(两组并行 + 故障注入 + 重启)"
	@echo "make clean    删除本地运行数据与缓存"

run:
	SNS_PORT=$(PORT) $(PYTHON) run_server.py --port $(PORT)

test:
	$(PYTHON) -m unittest discover -s tests -v

accept:
	$(PYTHON) acceptance.py

clean:
	rm -rf data __pycache__ numbersvc/__pycache__ tests/__pycache__ .pytest_cache
	find . -name '*.pyc' -delete
