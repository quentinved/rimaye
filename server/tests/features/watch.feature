Feature: A watch picks a line around it and gets it as a file
  A Garmin watch asks for the itineraries around where it stands that have a line, in as few words as its
  memory takes, then for the one picked as a GPX file: its own navigation opens that as a course.

  Background:
    Given Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    And Skitour's topo "Tête Pelouse, 3 combes et un confins" starting at 6.4836, 45.9231
    And the line of "Tête Pelouse, Face S depuis la Giettaz" goes from 6.5246, 45.8794 to 6.5094, 45.9092

  Scenario: Only the itineraries with a line are offered, each with the document to ask for
    When a watch at 6.52, 45.89 asks for the lines around it
    Then it is offered "Tête Pelouse, Face S depuis la Giettaz" and nothing else

  Scenario: The line picked comes as a GPX track with its name and its credit
    When a watch at 6.52, 45.89 asks for the lines around it
    And it asks for the first of them as a file
    Then it gets a GPX track named "Tête Pelouse, Face S depuis la Giettaz" from 6.5246, 45.8794 to 6.5094, 45.9092
    And the file is credited to "CC-BY-SA-4.0"

  Scenario: An itinerary without a line has no file
    When a watch asks for the file of "Tête Pelouse, 3 combes et un confins"
    Then there is none
