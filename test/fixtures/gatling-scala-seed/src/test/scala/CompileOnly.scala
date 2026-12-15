package fixture

import io.gatling.core.Predef._
import io.gatling.http.Predef._

class CompileOnly extends Simulation {
  val compileHttpDsl = http("fixture").get("/fixture")
}
