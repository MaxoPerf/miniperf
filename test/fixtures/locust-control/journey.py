import os
from locust import HttpUser, constant, task

sequence = 0


class User(HttpUser):
    host = os.environ["TARGET"]
    wait_time = constant(0.06)

    def on_start(self):
        global sequence
        sequence += 1
        self.number = sequence
        self.turn = 0
        self.client.get(f"/session/{self.number}", name="session")

    @task
    def checkout(self):
        self.turn += 1
        key = f"{self.number}/{self.turn}"
        self.client.get("/first/" + key, name="first")
        self.wait()
        self.client.get("/last/" + key, name="last")

    def on_stop(self):
        self.client.get(f"/retire/{self.number}", name="retire")
