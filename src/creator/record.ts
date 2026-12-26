export function hasOwnKey<T extends object>(object: T, key: PropertyKey): key is keyof T {
  return Object.hasOwn(object, key)
}

export function createRecord<T>(entries: Iterable<readonly [string, T]> = []): Record<string, T> {
  const record = Object.create(null) as Record<string, T>
  for (const [key, value] of entries) {
    Object.defineProperty(record, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    })
  }
  return record
}

export function withRecordEntry<T>(
  record: Readonly<Record<string, T>>,
  key: string,
  value: T,
): Record<string, T> {
  return createRecord([...Object.entries(record), [key, value]])
}

export function withoutRecordEntry<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Record<string, T> {
  return createRecord(Object.entries(record).filter(([entryKey]) => entryKey !== key))
}
