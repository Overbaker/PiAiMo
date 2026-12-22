export function rejectFaultInjectionBuild(bytes) {
  const marker = 'AIMO_SETUP_FAULT_INJECTION_BUILD';
  if (bytes.includes(Buffer.from(marker, 'utf8')) || bytes.includes(Buffer.from(marker, 'utf16le')))
    throw new Error('Fault-injection setup builds must never be packaged or published');
}
