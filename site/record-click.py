"""Plays the person in the cmd-record clip: once Chrome's window is up on the virtual display, click "Reserve book", then press
Enter in the recorder's terminal. Real X input (XTEST), so the page sees an ordinary trusted click. Usage: record-click.py :99"""
import os, subprocess, sys, time
from Xlib import X, display
from Xlib.ext import xtest

d = display.Display(sys.argv[1])
root = d.screen().root
deadline = time.time() + 120
while not any(w.get_wm_class() and 'chrome' in ''.join(w.get_wm_class()).lower() for w in root.query_tree().children):
    if time.time() > deadline:
        sys.exit('Chrome never opened a window')
    time.sleep(0.3)
time.sleep(4)   # the page loads and the recorder installs its listeners
xtest.fake_input(d, X.MotionNotify, x=60, y=105)   # the Reserve book button in a default Chrome window
d.sync(); time.sleep(0.4)
xtest.fake_input(d, X.ButtonPress, 1); d.sync(); time.sleep(0.1)
xtest.fake_input(d, X.ButtonRelease, 1); d.sync()
time.sleep(1.5)
subprocess.run(['tmux', '-L', os.environ.get('RECORD_SOCKET', 'default'), 'send-keys', '-t', os.environ.get('RECORD_SESSION', 'mprec'), 'Enter'], check=True)
