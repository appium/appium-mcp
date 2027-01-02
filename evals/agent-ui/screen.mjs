export function buttonXml(submitLabel, clicked, resultLabel = 'Done') {
  return `<android.widget.Button class="android.widget.Button" resource-id="demo:id/submit" text="${clicked ? resultLabel : submitLabel}" clickable="true" enabled="true" displayed="true"/>`;
}
