package demo;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;
import org.junit.jupiter.api.Test;

public class BookTest {
  static List<String> books() {
    return List.of("atlas", "ledger");
  }

  @Test
  void listsBooks() {
    assertEquals(List.of("atlas", "ledger"), books());
  }

  @Test
  void deliberateFailureWhenSwitched() {
    // Run with -Dminiperf.example.fail=true to see a failed_assertion outcome.
    if (Boolean.getBoolean("miniperf.example.fail")) assertEquals(0, books().size());
  }
}
