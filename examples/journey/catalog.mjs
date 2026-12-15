export function link({origin,id}) {
  return new URL('/books/'+encodeURIComponent(id),origin).href;
}
