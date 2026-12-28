import { readFileSync } from 'node:fs'
import { onTestFinished } from 'vitest'

type Value = Record<string, unknown>

/** Lists a step for the rest of the test, as the version after a changed format would. */
export function listStep<T>(steps: Record<number, T>, from: number, step: T): void {
    steps[from] = step
    onTestFinished(() => { Reflect.deleteProperty(steps, from) })
}

/** Settings as an imagined version 2: one group had another name, and there was a switch that is gone now. */
export function olderSettings(settings: object): Value {
    const { selection, ...rest } = settings as Value
    return { ...rest, schemaVersion: 2, triggers: selection, continuous: true }
}
export const settingsStep = ({ triggers, continuous: _continuous, ...rest }: Value): Value => ({ ...rest, selection: triggers })

/** The first published version of a stored value, see `packages/contracts/samples`. */
export function readSample(name: string): Value[] {
    // In a variable, or Vite rewrites the address as that of an asset.
    const file = `../../../../packages/contracts/samples/${name}.json`
    return JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as Value[]
}
