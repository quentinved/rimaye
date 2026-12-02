Feature: Plan's ideas say what people did on each route
  An idea is a route of the area asked, with the trip reports we hold on it: how many, the latest and its
  conditions, and how many were done within a month of the one asked, December being next to January.

  Background:
    Given Camptocamp's summit 37194 "Tête Pelouse" at 6.50944, 45.90917
    And Camptocamp's route "Tête Pelouse : Face S en AR" up summit 37194

  Scenario: The trip reports of a route are counted, and those around the month asked
    Given an outing on "Tête Pelouse : Face S en AR" on "2026-02-14" in "good" conditions
    And an outing on "Tête Pelouse : Face S en AR" on "2025-12-28" in "excellent" conditions
    And an outing on "Tête Pelouse : Face S en AR" on "2025-04-20" in "average" conditions
    When I ask for ideas around summit 37194 in "jan"
    Then "Tête Pelouse : Face S en AR" has 3 trip reports, 2 around that month, the latest on "2026-02-14" in "good" conditions

  Scenario: A month the API does not know is refused
    When I ask for ideas around summit 37194 in "january"
    Then the request is refused, naming "month"
