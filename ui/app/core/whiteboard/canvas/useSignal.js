import { useCallback, useSyncExternalStore } from 'react'

export function useSignal(signal) {
  const subscribe = useCallback(listener => signal.subscribe(listener), [signal])
  const snapshot = useCallback(() => signal.peek(), [signal])
  return useSyncExternalStore(subscribe, snapshot)
}
