// CTG's starter supplies the requested number of native threads. Its default controller can
// independently retire several finishers on the same count. Only the admission gate selects
// retirees here, so a held worker cannot cause a different user's session to be replaced.
export const jmeterWorkerTarget = "${__groovy(ctx.getThread() == null ? props.getProperty('miniperf_vus_target') : 1000)}";

export const jmeterWorkerSetup = `
def input = new File(props.getProperty('miniperf.target.file'))
def ack = new File(props.getProperty('miniperf.ack.file')).toPath()
def tmp = ack.resolveSibling(ack.fileName.toString() + '.tmp')
def state = [workers:[:], target:0, revision:-1L, interrupted:0]
def readRequest = { new groovy.json.JsonSlurper().parseText(input.text) }
def request = readRequest()
state.target = request.target
state.revision = request.revision
props.put('miniperf.control.workers', state)
props.setProperty('miniperf_vus_target', state.target.toString())
def setupThread = Thread.currentThread()
Thread.startDaemon('miniperf-control', {
    setupThread.join()
    while (true) {
        try {
            request = readRequest()
            def snapshot
            synchronized (state) {
                state.workers.entrySet().removeIf { entry ->
                    def worker = entry.value
                    if (worker.thread.isAlive()) return false
                    if (worker.busy) state.interrupted++
                    return true
                }
                if (request.revision > state.revision) {
                    state.target = request.target
                    state.revision = request.revision
                    state.workers.values().findAll { !it.retiring }.drop(state.target as int).each { it.retiring = true }
                    props.setProperty('miniperf_vus_target', state.target.toString())
                }
                def ids = state.workers.keySet().toList()
                def draining = ids.findAll { state.workers[it].retiring }
                snapshot = [active:ids.size(), workerIds:ids, draining:draining.size(), drainingIds:draining,
                    nativeActive:org.apache.jmeter.threads.JMeterContextService.getNumberOfThreads(),
                    target:state.target, revision:state.revision, interrupted:state.interrupted, updatedAt:System.currentTimeMillis()]
            }
            java.nio.file.Files.writeString(tmp, groovy.json.JsonOutput.toJson(snapshot))
            java.nio.file.Files.move(tmp,ack,java.nio.file.StandardCopyOption.ATOMIC_MOVE,java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        } catch (Exception failure) {
            log.error('JMeter worker observation failed', failure)
            return
        }
        Thread.sleep(25)
    }
})
SampleResult.setIgnore()
`;

export function jmeterIterationBoundary(enter: boolean): string {
  return `def state = props.get('miniperf.control.workers')
def id = (ctx.getThreadNum()+1).toString()
synchronized (state) {
    def worker = state.workers[id]
    ${enter ? `if (worker == null) {
        worker = [thread:Thread.currentThread(), retiring:state.workers.values().count { !it.retiring } >= state.target]
        state.workers[id] = worker
    }
    worker.busy = !worker.retiring` : 'worker.busy = false'}
    if (worker.retiring) ctx.getThread().stop()
}`;
}
