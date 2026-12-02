"""测试公共夹具: 每个用例独立的数据目录 + 可控时钟 + 已完成崩溃恢复的服务。"""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from notifier.clock import FakeClock
from notifier.service import NotificationService
from notifier.store import FileStore


@pytest.fixture
def clock():
    return FakeClock(start=1000.0)


@pytest.fixture
def store(tmp_path):
    return FileStore(str(tmp_path / "data"))


@pytest.fixture
def service(store, clock):
    return NotificationService(store, clock)


@pytest.fixture
def welcome_template(service):
    """标准模板, 带两个必填占位符。"""
    return service.save_template(
        "welcome",
        title="你好 {{name}}",
        body="{{name}}, 你的站点 {{site}} 已开通, 收件人 {{recipient_label}}。",
    )
