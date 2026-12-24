Feature: An outing or a route someone sends shows once the owner has read it
  People cut their recording, say what it was and send it. The owner reads it on the board; published, it is a
  page like the others, on the map, in the lists and in the search. It can be taken down.

  Scenario: Nothing shows before the owner publishes it
    When Lise sends the outing "Tête Pelouse par la combe" with the email "lise@example.org"
    Then it waits for the owner
    And the search for "pelouse combe" finds nothing
    When a stranger tries to publish it
    Then they are turned away
    And the search for "pelouse combe" finds nothing

  Scenario: Published, it is found, drawn and credited, and can be taken down
    When Lise sends the outing "Tête Pelouse par la combe" with the email "lise@example.org"
    And the owner publishes it
    Then the search for "pelouse combe" finds "Tête Pelouse par la combe" by "Lise"
    And its page draws its line and never says "lise@example.org"
    And the map draws it around 6.52, 45.89
    When the owner takes it down
    Then the search for "pelouse combe" finds nothing
    And its page is gone
