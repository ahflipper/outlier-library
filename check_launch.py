"""Isolated Windows packaging smoke test. Never opens a browser."""
import http.client
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent


def run():
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        folder = Path(temp)
        for name in ('Start.bat','Setup.bat','serve.py','store.py','domain.py','extract.py','requirements.txt'):
            shutil.copyfile(ROOT/name,folder/name)
        shutil.copytree(ROOT/'frontend'/'dist',folder/'frontend'/'dist')
        # Only instrument shutdown, so the test never needs to control another process.
        script = folder/'serve.py'
        original = script.read_text(encoding='utf8')
        assert 'server.run(sockets=[sock])' in original
        script.write_text(original.replace('server.run(sockets=[sock])', '''
    def end_test():
        for _ in range(600):
            if (HOME/'stop-test').exists():
                break
            time.sleep(.1)
        server.should_exit = True
    threading.Thread(target=end_test,daemon=True).start()
    server.run(sockets=[sock])'''),encoding='utf8')
        command = ['cmd.exe','/d','/c','Start.bat','--headless']
        subprocess.run(['cmd.exe','/d','/c','Setup.bat','--batch'],cwd=folder,check=True,timeout=240)
        server = subprocess.Popen(command,cwd=folder)
        try:
            for _ in range(100):
                assert server.poll() is None, "Launcher exited early"
                time.sleep(.15)
                if (folder/'data'/'library.db').exists():
                    try:
                        connection = http.client.HTTPConnection('127.0.0.1',8765,timeout=2)
                        connection.request('GET','/')
                        response = connection.getresponse()
                        assert response.status == 200 and b'id="root"' in response.read()
                        connection.close()
                        break
                    except OSError:
                        continue
            else:
                raise AssertionError("No response")
            second = subprocess.run(command,cwd=folder,capture_output=True,timeout=20,check=True)
            assert b'Already running' in second.stdout and server.poll() is None
            print("Production root and duplicate launch passed")
        finally:
            (folder/'stop-test').touch()
            assert server.wait(timeout=70) == 0
        print("Clean server shutdown passed")


if __name__ == '__main__':
    run()

