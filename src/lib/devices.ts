export interface DeviceProfile {
  id: string
  name: string
  width: number
  height: number
  note: string
}

export const DEVICES: DeviceProfile[] = [
  { id: "pw2", name: "Kindle Paperwhite 1 / 2", width: 758, height: 1024, note: '6" · 212 ppi' },
  { id: "pw34", name: "Kindle Paperwhite 3 / 4 · Voyage · 11", width: 1072, height: 1448, note: '6" · 300 ppi' },
  { id: "pw5", name: "Kindle Paperwhite 5 / Signature", width: 1236, height: 1648, note: '6.8" · 300 ppi' },
  { id: "pw6", name: "Kindle Paperwhite 6 / Colorsoft", width: 1272, height: 1696, note: '7" · 300 ppi' },
  { id: "oasis", name: "Kindle Oasis 2 / 3", width: 1264, height: 1680, note: '7" · 300 ppi' },
  { id: "scribe", name: "Kindle Scribe 1 / 2", width: 1860, height: 2480, note: '10.2" · 300 ppi' },
  { id: "basic", name: "Kindle 基础版 8 / 10", width: 600, height: 800, note: '6" · 167 ppi' },
]

export const DEFAULT_DEVICE_ID = "pw2"

export function getDevice(id: string): DeviceProfile {
  return DEVICES.find((device) => device.id === id) ?? DEVICES[0]
}

export type FitMode = "stretch" | "cover" | "contain" | "original"
export type ReadingDirection = "auto" | "rtl" | "ltr"
