export function formatDeliveryDateTime(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

export function formatDeliveryInterval(input: {
  startsAt: Date;
  endsAt: Date;
  timezone: string;
}): string {
  return `${formatDeliveryDateTime(input.startsAt, input.timezone)} — ${formatDeliveryDateTime(input.endsAt, input.timezone)} (${input.timezone})`;
}
