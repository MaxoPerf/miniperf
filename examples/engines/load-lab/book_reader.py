import csv
from html import escape
from itertools import cycle
from pathlib import Path

from locust import HttpUser, constant, task


with Path(__file__).with_name("items.csv").open(encoding="utf-8", newline="") as source:
    items = [row["item"] for row in csv.DictReader(source)]
if not items or not all(items):
    raise ValueError("Provide at least one item and fill every item cell")


class Reader(HttpUser):
    host = "http://127.0.0.1:8787"
    wait_time = constant(1)

    def on_start(self):
        self.books = cycle(items)

    @task
    def lookup(self):
        item = next(self.books)
        with self.client.get(
            "/", params={"item": item}, name="Look up book", catch_response=True
        ) as response:
            expected = f'<p id="item">{escape(item, quote=False)}</p>'
            if response.status_code == 200 and expected not in response.text:
                response.failure("The server returned a different book")
