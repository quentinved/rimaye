Feature: The admin page says what the database holds
  It counts each source's documents and places, and the messages people sent. Only the owner reads it; even so
  it shows no message and no email: those stay in the roadmap's inbox.

  # One scenario: the server keeps the admin answer a minute, so a second one would read the first one's.
  Scenario: Documents and places are counted by source, and feedback only by number
    Given Camptocamp's summit 37194 "Tête Pelouse" at 6.50944, 45.90917
    And Camptocamp's route "Tête Pelouse : Face S en AR" up summit 37194
    And Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    And Skitour's topo "Tête Pelouse, 3 combes et un confins" starting at 6.4836, 45.9231
    And someone sent "The slope layer is blank on my phone" from "alex@example.org"
    When a stranger opens the admin page
    Then they are turned away
    When the owner opens the admin page
    Then it counts these documents:
      | source  | kind  | count |
      | c2c     | route | 1     |
      | skitour | route | 2     |
    And it counts these places:
      | source | kind   | count |
      | c2c    | summit | 1     |
    And it counts 1 message to read
    And nothing in it reads "The slope layer is blank on my phone" or "alex@example.org"
