import csv
from pathlib import Path
from urllib.parse import urlencode

import pytest
from selenium import webdriver
from selenium.webdriver.common.by import By


with Path(__file__).with_name("items.csv").open(encoding="utf-8", newline="") as source:
    items = [row["item"] for row in csv.DictReader(source)]


@pytest.mark.parametrize("item", items)
def test_books(item):
    options = webdriver.ChromeOptions()
    options.add_argument("--headless=new")
    with webdriver.Chrome(options=options) as browser:
        browser.get("http://127.0.0.1:8787/?" + urlencode({"item": item}))
        assert browser.find_element(By.TAG_NAME, "h1").text == "Books"
        assert browser.find_element(By.ID, "item").text == item
