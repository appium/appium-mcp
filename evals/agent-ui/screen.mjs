export function buttonXml(submitLabel, clicked) {
  return `<android.widget.Button class="android.widget.Button" resource-id="demo:id/submit" text="${clicked ? 'Done' : submitLabel}" clickable="true" enabled="true" displayed="true"/>`;
}
