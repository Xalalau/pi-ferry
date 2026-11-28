// Ferry-only view. Command admission, negotiation, scope, expiry and single-use
// /pick tickets belong to controls. No typed provider names or commands.
export function voiceSettingsView(snapshot, changeable, ticket) {
  const { canTranscribe, canSynthesize, input, replyMode } = snapshot;
  const lines = ['Ferry voice · selected session only'];
  const rows = [], button = (text, change) => ({ text, command: ticket({ kind: 'voice', snapshot, change }) });
  if (!canTranscribe && !canSynthesize) lines.push('No local Ferry speech provider is registered for this session. Uploaded recordings remain files; there is no automatic speech recognition or audio reply.');
  if (canTranscribe) {
    lines.push(`Transcription: ${input ? 'on' : 'off'}. When on, an admitted audio file is given to the registered local provider. Its transcript becomes part of the shared Pi prompt.`);
    if (changeable) rows.push([button(input ? 'Disable transcription' : 'Enable transcription', { input: !input })]);
  }
  if (canSynthesize) {
    lines.push(`Voice replies: ${replyMode}. The local provider receives the publishable final text. A successful audio file is visible to readers of this shared timeline.`,
      'Off: no synthesis. Manual: explicit Ferry voice action only. Mirror: also reply to audio with audio. Always: also synthesize text answers.');
    if (changeable) {
      const buttons = ['off', 'manual', 'mirror', 'always'].filter(mode => mode !== replyMode)
        .map(mode => button(`Reply: ${mode}`, { replyMode: mode }));
      rows.push(...buttons.map(b => [b]));
    }
  }
  if (!changeable && (canTranscribe || canSynthesize)) lines.push('Changes require an idle session and empty Ferry queue.');
  rows.push([{ text: '⬆️ Settings', command: '/settings' }]);
  return { text: lines.join('\n'), inline_keyboard: rows };
}
