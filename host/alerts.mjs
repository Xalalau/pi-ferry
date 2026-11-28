// Separate opt-in client resource. Never included in default extension discovery.
import { Type } from '@sinclair/typebox';
import { registerAlertTool } from './client.mjs';

export default function authorizedAlerts(pi) {
  registerAlertTool(pi, Type);
}
