/** The browser thread owns its native data row. The TypeScript peer owns sessions and HTTP. */
export const publisherBridge = String.raw`
class TestDataBridge:
    def __init__(self, command, endpoint, iteration=None):
        self.iteration = iteration
        self.command, self.endpoint, self.child = command, endpoint, None

    def send(self, message):
        try:
            self.child.stdin.write(json.dumps(message) + '\n')
            self.child.stdin.flush()
            reply = json.loads(self.child.stdout.readline())
        except (BrokenPipeError, ValueError):
            raise RuntimeError('Test data publisher stopped unexpectedly') from None
        if not reply.get('ok'):
            raise RuntimeError(reply['error'])

    def perform(self, action):
        import subprocess
        if self.child is None:
            self.child = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding='utf-8')
            self.send({'endpoint': self.endpoint})
        row = None
        if action['passRowIndex'] and self.iteration is not None:
            row = self.iteration
        elif action['passRowIndex']:
            try:
                from apiritif import get_from_thread_store
            except ModuleNotFoundError as error:
                if error.name != 'apiritif':
                    raise
            else:
                row = get_from_thread_store('current_iteration')
            # A generated journey starts at iteration zero when a worker has not supplied a row.
            if row is None:
                row = 0
        self.send({'action': action, 'rowIndex': row})

    def close(self):
        if self.child is not None:
            import subprocess
            try:
                self.child.stdin.close()
            except BrokenPipeError:
                pass
            try:
                self.child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()
            self.child.stdout.close()
`;
