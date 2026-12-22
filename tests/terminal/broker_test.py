"""Capacity and coalescing under the same private owner identity."""
import asyncio
import importlib.util
from pathlib import Path
import unittest

SOURCE = Path(__file__).resolve().parents[2] / "src/owner/broker.py"
spec = importlib.util.spec_from_file_location("broker", SOURCE)
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)


class Broker(unittest.IsolatedAsyncioTestCase):
    def test_limit_reserves_status_and_saves_but_never_expands_total(self):
        requests = broker.Requests()
        for i in range(6):
            self.assertTrue(requests.enter(i, {"op":"owner.read"}))
        self.assertFalse(requests.enter(6, {"op":"library.stats"}))
        self.assertTrue(requests.enter(7, {"op":"messages.put", "key":"id"}))
        self.assertTrue(requests.enter(8, {"op":"operations.status"}))
        self.assertFalse(requests.enter(9, {"op":"operations.status"}))
        requests.leave(1)
        self.assertTrue(requests.enter(9, {"op":"library.stats"}))
        for i in range(10):
            requests.leave(i)
        self.assertFalse(requests.ordinary or requests.pending)

    async def test_only_unfinished_equal_reads_share_and_only_two_run(self):
        requests = broker.Requests()
        events = [asyncio.Event() for _ in range(3)]
        started = asyncio.Queue()
        async def run(i):
            await started.put(i)
            await events[i].wait()
            return i
        def read(i):
            return asyncio.create_task(requests.read(bytes([i]),lambda:run(i)))
        work = [read(i) for i in (0,0,1,2)]
        self.assertEqual([await started.get(),await started.get()],[0,1])
        self.assertTrue(started.empty())
        events[0].set()
        self.assertEqual(await started.get(),2)
        events[1].set()
        events[2].set()
        self.assertEqual(await asyncio.gather(*work),[0,0,1,2])
        self.assertEqual(await read(0),0)
        self.assertEqual(await started.get(),0)

    async def test_prior_result_cannot_displace_a_read_started_after_a_write(self):
        requests = broker.Requests()
        a, b = asyncio.Event(), asyncio.Event()
        started = asyncio.Queue()
        async def call(event):
            await started.put(event)
            await event.wait()
            return event is b
        def read(event):
            return asyncio.create_task(requests.read(b"same", lambda:call(event)))
        first = read(a)
        self.assertIs(await started.get(),a)
        requests.invalidate()
        second = read(b)
        self.assertIs(await started.get(),b)
        a.set()
        self.assertFalse(await first)
        third = read(a)
        await asyncio.sleep(0)
        b.set()
        self.assertEqual(await asyncio.gather(second,third),[True,True])
        self.assertTrue(started.empty())

    async def test_read_failure_is_not_cached_or_retried(self):
        requests = broker.Requests()
        calls = 0
        async def request():
            nonlocal calls
            calls += 1
            if calls == 1:
                raise ConnectionError()
            return "recovered"
        with self.assertRaises(ConnectionError):
            await requests.read(b"x",request)
        self.assertEqual(calls,1)
        self.assertEqual(await requests.read(b"x",request),"recovered")


if __name__ == "__main__":
    unittest.main()
