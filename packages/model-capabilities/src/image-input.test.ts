import { PROVIDER_PROTOCOLS, type ProviderProtocol, type RemoteCatalogSnapshot } from '@limid/contracts'
import { describe, expect, it } from 'vitest'
import { supportsImageInput } from './image-input'
import type { ModelCapabilitiesV1 } from './types'

const entry = (protocol: ProviderProtocol, modelPattern: string, imageInput?: boolean): ModelCapabilitiesV1 => ({
    schemaVersion: 1, modelPattern, protocol, reasoning: { kind: 'unsupported' }, temperature: { supported: false }, parameterStyle: 'none',
    ...(imageInput === undefined ? {} : { imageInput }),
})
const snapshot = (day: string, ...entries: ModelCapabilitiesV1[]): RemoteCatalogSnapshot => ({
    source: 'models.dev', fetchedAt: `${day}T00:00:00.000Z`,
    catalog: { schemaVersion: 1, catalogVersion: day, publishedAt: `${day}T00:00:00.000Z`, entries },
})

describe('supportsImageInput', () => {
    it('does not guess for a model no catalog knows', () => {
        for (const protocol of PROVIDER_PROTOCOLS) for (const id of ['my-own-model', '']) expect(supportsImageInput(protocol, id, {}), protocol).toBeUndefined()
        // Another protocol's entry says nothing about this one.
        expect(supportsImageInput('openai-responses', 'o3', { packaged: snapshot('2026-12-01', entry('openai-chat', 'o3', true)) })).toBeUndefined()
    })

    it('follows the catalog fetched last and falls back to the other one', () => {
        const catalogs = {
            packaged: snapshot('2026-12-01', entry('openai-chat', 'both', false), entry('openai-chat', 'packaged-only', true), entry('openai-chat', 'silent', true)),
            // An older download does not carry the field.
            refreshed: snapshot('2026-12-24', entry('openai-chat', 'both', true), entry('openai-chat', 'silent'), entry('openai-chat', 'silent-everywhere')),
        }
        expect(['Both', 'packaged-only', 'silent', 'silent-everywhere'].map((id) => supportsImageInput('openai-chat', id, catalogs))).toEqual([true, true, true, undefined])
    })
})
