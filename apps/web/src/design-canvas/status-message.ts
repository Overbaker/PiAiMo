import { useState } from 'react';

/** A transient status line whose alert role is chosen by the caller, never inferred from its wording (which differs by language). */
export function useStatusMessage() {
  const [state, setState] = useState({ text: '', alert: false });
  return { message: state.text, role: state.alert ? 'alert' as const : 'status' as const, show: (text: string, alert = false) => setState({ text, alert }) };
}
