"""Windows 下给 uvicorn 提供 SelectorEventLoop 工厂。

psycopg3 异步模式(psycopg_pool/AsyncPostgresSaver)不兼容 Windows 默认的
ProactorEventLoop(依赖 add_reader/add_writer,Proactor 不支持),连接会一直
失败;而 uvicorn 0.36+ 在 Windows 固定用 Proactor(--reload 除外)。

uvicorn 约定:--loop 指向的自定义导入串被无参调用,须返回【循环实例】
(注意区别于内置 loop 工厂返回"类"的约定)。

用法(启动参数显式指定本工厂):
    python -m uvicorn app.main:app --loop app.win_selector_loop:selector_loop ...
"""
import asyncio


def selector_loop():
    """返回 SelectorEventLoop 实例(无参,uvicorn 自定义 --loop 约定)"""
    return asyncio.SelectorEventLoop()
