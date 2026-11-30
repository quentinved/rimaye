Feature: A mountain's page lists every way up it
  Camptocamp links its own routes to a summit. Skitour links none, and gives where a topo starts, not its
  summit: a topo is the summit's when it names it before its comma and starts within 8 km.

  Background:
    Given Camptocamp's summit 37194 "Tête Pelouse" at 6.50944, 45.90917

  Scenario: Camptocamp's routes come first, then Skitour's topos
    Given Camptocamp's route "Tête Pelouse : Face S en AR" up summit 37194
    And Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    When I open the page of summit 37194
    Then its ways up are:
      | source  | title                                  |
      | c2c     | Tête Pelouse : Face S en AR            |
      | skitour | Tête Pelouse, Face S depuis la Giettaz |

  Scenario: Skitour's topos are listed when Camptocamp does not answer
    Given Camptocamp's route "Tête Pelouse : Face S en AR" up summit 37194
    And Skitour's topo "Tête Pelouse, 3 combes et un confins" starting at 6.4836, 45.9231
    And Camptocamp does not answer
    When I open the page of summit 37194
    Then its ways up are:
      | source  | title                                |
      | skitour | Tête Pelouse, 3 combes et un confins |

  Scenario: A topo up the summit next door is not one of its ways up
    Given Skitour's topo "Paré de Joux (Pointe E), Couloir SW" starting at 6.51, 45.90
    When I open the page of summit 37194
    Then it lists no way up

  Scenario: A topo starting further than 8 km away is not listed
    Given Skitour's topo "Tête Pelouse, depuis Annecy" starting at 6.13, 45.90
    When I open the page of summit 37194
    Then it lists no way up

  Scenario: A summit of the same name 20 km away keeps its own topos
    Given Camptocamp's summit 39595 "Tête Pelouse" at 6.73362, 45.99982
    And Skitour's topo "Tête Pelouse, Par la piste des Cascades (Sixt)" starting at 6.7645, 46.0433
    And Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    When I open the page of summit 39595
    Then its ways up are:
      | source  | title                                          |
      | skitour | Tête Pelouse, Par la piste des Cascades (Sixt) |
