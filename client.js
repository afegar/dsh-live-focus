/**
 * dsh-live-focus — Web client half.
 *
 * A zero-size entry in the session-scoped composer dock reports which
 * conversation is on screen. Switching conversations unmounts the old entry and
 * mounts the new one, so the Host always knows what the person is looking at.
 */
window.__ModuleLoader__.load({
  id: 'dsh-live-focus',
  factory(require) {
    const React = require('react')
    const ENDPOINT = 'api/live-focus/active'

    let seq = 0

    /** Tell the Host which conversation is open; failures stay silent. */
    function report(sessionId) {
      seq += 1
      try {
        const result = fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-live-focus': '1' },
          body: JSON.stringify({ sessionId: sessionId || '', seq }),
          keepalive: true,
        })
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        /* an unreachable Host keeps the previous report; the gate stays conservative */
      }
    }

    function Reporter(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      React.useEffect(() => {
        if (!sessionId) return undefined
        report(sessionId)
        return () => { report('') }
      }, [sessionId])
      return null
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'live-focus-reporter',
          order: 1000,
        }, Reporter))
      },
    }
  },
})
