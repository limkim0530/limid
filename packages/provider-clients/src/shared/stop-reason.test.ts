import { describe, expect, it } from 'vitest'
import { stoppedEarlyError } from './stop-reason'

describe('stoppedEarlyError', () => {
    it('names a short identifier so the cause can be found', () => {
        expect(stoppedEarlyError('network_error')).toMatchObject({ code: 'STREAM_INTERRUPTED', reason: 'stream-stopped', retryable: true, message: 'The provider stopped generating (network_error).' })
    })

    it.each([undefined, null, 7, '', 'free text from the provider', 'x'.repeat(65)])('leaves out anything else: %s', (reason) => {
        expect(stoppedEarlyError(reason).message).toBe('The provider stopped generating early.')
    })
})
