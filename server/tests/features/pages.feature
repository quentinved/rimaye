Feature: Every route has a page of its own that a search engine can read
  Someone types a route's name in a search engine: its page has to say in plain HTML what we hold on it, at one
  address with its name in it, linked from the routes beside it. A route we know next to nothing about opens the
  same way, but search engines are told to leave it out.

  Background:
    Given Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    And "Tête Pelouse, Face S depuis la Giettaz" is graded "2.2", with 1100 m to climb
    And the line of "Tête Pelouse, Face S depuis la Giettaz" goes from 6.5246, 45.8794 to 6.5094, 45.9092
    And Skitour's topo "Tête Pelouse, 3 combes et un confins" starting at 6.4836, 45.9231

  Scenario: An old link leads to the route's own address
    When I follow an old link to "Tête Pelouse, Face S depuis la Giettaz"
    Then I am sent for good to the page of "Tête Pelouse, Face S depuis la Giettaz", named "tete-pelouse-face-s-depuis-la-giettaz"

  Scenario: Its page says what is known of it and leads to the routes beside it
    When I open the page of "Tête Pelouse, Face S depuis la Giettaz"
    Then the page reads "<h1>Tête Pelouse, Face S depuis la Giettaz</h1>"
    And the page reads "<dt>Difficulté</dt><dd>2.2</dd>"
    And it links to the page of "Tête Pelouse, 3 combes et un confins"
    And search engines are given "Tête Pelouse, Face S depuis la Giettaz"

  Scenario: A route we know nothing of but its name is left out of search engines
    When I open the page of "Tête Pelouse, 3 combes et un confins"
    Then the page reads "<h1>Tête Pelouse, 3 combes et un confins</h1>"
    And search engines are told to leave "Tête Pelouse, 3 combes et un confins" out

  Scenario: An address that leads nowhere says so
    When I open "/itineraire/c2c-999999999/nulle-part"
    Then there is no such page
    When I open "/itineraires/ski-de-rando/atlantide"
    Then there is no such page
