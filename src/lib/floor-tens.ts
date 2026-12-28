/** «Больше 380» — округляем ВНИЗ до десятков: цифра не врёт ни в одну сторону. */
export function floorTens(n: number): number {
  return n >= 20 ? Math.floor(n / 10) * 10 : n;
}
