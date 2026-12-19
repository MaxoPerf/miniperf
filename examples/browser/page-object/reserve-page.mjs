// A Playwright page object. `inject: [page]` passes the journey's own page to the constructor.
export class ReservePage {
  constructor(page) { this.page = page; }

  async reserve(book) {
    await this.page.getByLabel('Book').fill(book);
    await this.page.getByRole('button', { name: 'Reserve' }).click();
    return this.page.getByRole('status').innerText();
  }
}
