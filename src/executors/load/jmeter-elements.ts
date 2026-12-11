export const escapeJmx = (s: string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
export const prop = (name: string, value: string | number) => `<stringProp name="${name}">${escapeJmx(String(value))}</stringProp>`;
export const bool = (name: string, value: boolean) => `<boolProp name="${name}">${value}</boolProp>`;

export function element(type: string, gui: string, label: string, properties: string, children = ''): string {
  return `<${type} guiclass="${gui}" testclass="${type}" testname="${escapeJmx(label)}" enabled="true">${properties}</${type}><hashTree>${children}</hashTree>`;
}
