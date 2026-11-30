Feature: The itineraries around a place, from one site or both
  A mountain's page asks each site for its own best itineraries around, so Skitour's topos are not
  crowded out by Camptocamp's best-written routes.

  Background:
    Given Camptocamp's summit 37194 "Tête Pelouse" at 6.50944, 45.90917
    And Camptocamp's route "Tête Pelouse : Face S en AR" up summit 37194
    And Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794

  Scenario: Asking for Skitour's itineraries leaves Camptocamp's out
    When I look for "skitour" routes around summit 37194
    Then I get:
      | source  | title                                  |
      | skitour | Tête Pelouse, Face S depuis la Giettaz |

  Scenario: Asking for Camptocamp's itineraries leaves Skitour's out
    When I look for "c2c" routes around summit 37194
    Then I get:
      | source | title                       |
      | c2c    | Tête Pelouse : Face S en AR |

  Scenario: A site Versant does not read is refused
    When I look for "strava" routes around summit 37194
    Then the request is refused, naming "src"
