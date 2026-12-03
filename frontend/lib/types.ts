export type AttendanceRecord = {
  id: string
  date: string
  time: string
  status: 'present' | 'absent'
  scan_id: string | null
  student: {
    id: string
    fullname: string
    sid: string
  } | null
  academic: {
    id: string
    term: string
    year: string
  } | null
  device: {
    id: string
    form: string
    class: string
  } | null
}

export type SummaryAttendanceRecord = Omit<AttendanceRecord, 'id' | 'date' | 'time' | 'scan_id'>

export type Student = {
  id: string
  sid: string
  fullname: string
  form: string
  fin1: number
  fin2: number
  status: 'active' | 'inactive'
  created_at: string
  device_id: string
}

export type Device = {
  id: string
  form: string
  class: string
}

/**
 * A device as the Devices page lists it, with whether it has its own key.
 * Never carries the key or the full hash: keyFingerprint is the first 8 hex
 * characters of devices.secret_hash (null = no key yet).
 */
export type DeviceWithKey = Device & {
  keyFingerprint: string | null
  keySetAt: string | null
  /** The device's setup-portal Wi-Fi password (firmware >= 1.15.0); null = no key, so it's the default. */
  setupPassword: string | null
}

export type AcademicTerm = {
  id: string
  term: string
  year: string
  status: 'active' | 'inactive'
  start_date: string | null
  end_date: string | null
}
