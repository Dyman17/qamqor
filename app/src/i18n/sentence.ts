/** A word of the dictionary used as a row value starts the value: "нет данных" is "Нет данных" there (and stays lowercase after a colon in a line). */
export const sentence = (s: string): string => (s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s);
