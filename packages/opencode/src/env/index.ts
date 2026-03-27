import { Instance } from "../project/instance"

export namespace Env {
  // Lazy initialization avoids circular dependency TDZ error when the worker
  // thread loads modules in a different order than the main thread.
  let _state: (() => Record<string, string | undefined>) | undefined
  function state(): Record<string, string | undefined> {
    if (!_state) {
      _state = Instance.state(() => {
        // Create a shallow copy to isolate environment per instance
        // Prevents parallel tests from interfering with each other's env vars
        return { ...process.env } as Record<string, string | undefined>
      })
    }
    return _state()
  }

  export function get(key: string) {
    return state()[key]
  }

  export function all() {
    return state()
  }

  export function set(key: string, value: string) {
    state()[key] = value
  }

  export function remove(key: string) {
    delete state()[key]
  }
}
