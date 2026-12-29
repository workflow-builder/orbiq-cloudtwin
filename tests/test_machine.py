"""Synthetic process and Codex event fixtures only."""
import json
import os
from io import BytesIO
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch
try:
    from nm import machine, machine_events
    from nm import __main__ as cli
except ModuleNotFoundError:
    from packages.cloudtwin.cli import machine, machine_events
    from packages.cloudtwin.cli import __main__ as cli


class Machine(unittest.TestCase):
    def test_local_consent_and_demo_isolation(self):
        def post(body, demo=False, origin='http://127.0.0.1:4040'):
            result=[]
            def simulate(cls, port, browser, token, bind):
                bind('127.0.0.1:4040', 'http://127.0.0.1:4040')
                handler=object.__new__(cls)
                handler.path='/machine'
                data=json.dumps(body).encode()
                handler.headers={'Host':'127.0.0.1:4040','Origin':origin,
                                 'X-CloudTwin':token,'Content-Length':str(len(data))}
                handler.rfile=BytesIO(data)
                handler.send_error=result.append
                handler.send=lambda data, status=200: result.append(status)
                handler.do_POST()
            with patch.object(cli,'serve',simulate), patch.object(cli,'asset',return_value=Mock()):
                cli.console(demo=demo)
            return result
        with patch.object(machine,'capture',return_value={'processes':[]}) as read, \
             patch.object(cli,'db',side_effect=AssertionError('local-only view touched cloud history')):
            self.assertEqual(post({}), [403])
            self.assertEqual(post({'consent':True},demo=True), [403])
            self.assertEqual(post({'consent':True},origin='http://example.test'), [403])
            self.assertEqual(post({'consent':True,'agents':'yes'}), [400])
            self.assertEqual(post({'consent':True,'path':'irrelevant'}), [400])
            read.assert_not_called()
            self.assertEqual(post({'consent':True}), [200])
            read.assert_called_once_with(False)
            self.assertEqual(post({'consent':True,'agents':True}), [200])
            read.assert_called_with(True)

    def test_names_and_memory(self):
        a, b, c = machine._mac_rows(
            "12 1 1234 02-01:04:05 S 3:07.34 /Users/user/Tools/UI.app/Contents/Helper.app/MacOS/Render Worker\n"
            "13 1 345 01:06 R 0:00.00 /usr/libexec/process\n"
            "14 1 456 04:00 D 0:01.00 ./private/input\n")
        self.assertEqual((a['name'], a['app'], a['rss'], a['elapsed']), ('Render Worker', 'UI', 1234, 176645))
        self.assertAlmostEqual(a['time'], 187.34)
        self.assertTrue(b['system'])
        self.assertNotIn('/', c['name'])
        self.assertNotIn('user', json.dumps(a))

    def test_cpu_and_listeners(self):
        row = dict(pid=10, parent=1, name='test', app='', time=10, elapsed=30)
        before = {10: row}
        ports = machine._ports('p10\nn127.0.0.1:5433\nn[::1]:5433\nn*:9999\nn10.0.0.1:443')
        self.assertEqual(ports, {10: {5433}})
        after = {10: dict(row, time=13, elapsed=32)}
        result = machine._merge(before, after, 2, ports)[0]
        self.assertEqual((result['cpu'], result['ports']), (150, [5433]))
        self.assertNotIn('time', result)
        for other in [dict(row, name='different'), dict(row, elapsed=1), dict(row, time=5)]:
            self.assertIsNone(machine._merge(before, {10:other}, 1, None)[0]['cpu'])

    def test_no_agent_read_by_default(self):
        with patch.object(machine, '_processes', return_value={}), patch.object(machine, '_listeners', return_value=None), \
             patch.object(machine, '_hardware'), patch.object(machine, '_containers'), \
             patch.object(machine, 'codex_activity') as read, patch.object(machine.time,'sleep'):
            self.assertNotIn("agents", machine.capture())
            read.assert_not_called()

    def test_recent_events(self):
        end = 1800000000
        def event(at, kind, **data):
            return json.dumps(dict(timestamp=datetime.fromtimestamp(end+at, timezone.utc).isoformat(),
                 type=kind, payload=dict(**data, text="PRIVATE MESSAGE")))+"\n"
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            self.assertIsNone(machine_events.codex_activity(base/"missing", end))
            self.assertEqual(machine_events.codex_activity(base,end)["threads"],[])
            f = base/"rollout-test.jsonl"
            f.write_text(event(-500, 'session_meta', source='cli')+
                         event(-320,'event_msg',type='task_started',turn_id='private-id')+
                         event(-305,'response_item',type='function_call',call_id='old')+
                         event(-40,'response_item',type='function_call',call_id='secret')*2+
                         event(-38,'response_item',type='function_call_output',call_id='secret')+
                         event(-20,'response_item',type='custom_tool_call',call_id='second')+
                         event(5,'event_msg',type='task_complete',turn_id='private-id'))
            sub = base/"rollout-sub.jsonl"
            sub.write_text(event(-22,'session_meta',source={'subagent':'review'})+
                           event(-21,'event_msg',type='task_started',turn_id='turn')+
                           event(-20,'event_msg',type='turn_aborted',turn_id='turn'))
            for path in (f, sub):
                os.utime(path,(end,end))
            result=machine_events.codex_activity(base,end)
            self.assertFalse(result['partial'])
            self.assertEqual(result['threads'],[
                dict(subagent=False,turns=[[0,None]],calls=[[260,262],[280,None]]),
                dict(subagent=True,turns=[[279,280]],calls=[])])
            with patch.object(machine_events,'FILE_LIMIT',210):
                self.assertTrue(machine_events.codex_activity(base,end)['partial'])

    def test_linux_units(self):
        fake = Path('/proc/321/stat')
        fields = ['S','1']+['0']*17+['2000','0','4']
        fields[11:13] = ['200','25']
        with patch.object(Path,'iterdir',return_value=[fake.parent]), \
             patch.object(Path,'read_text',side_effect=['100.0 0','321 (name with ) space) '+' '.join(fields)]), \
             patch.object(os,'sysconf',side_effect=[100,4096],create=True):
            p = next(machine._linux_rows())
            self.assertEqual((p['time'],p['elapsed'],p['rss']), (2.25,80,16))
