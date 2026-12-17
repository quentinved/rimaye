Feature: What the language model writes is asked for once, checked and kept
  The server asks the model only what it has not kept, counts what each call cost, and gives the page only
  what it checked. Here the model is a fake that answers what each scenario gives it.

  Background:
    Given the owner gave me an access code

  Scenario: A sentence the search box does not read is read once, then kept
    Given the model answers:
      """
      {"is_wish": true, "activity": "any", "season": "any", "ascent_min_m": 0, "ascent_max_m": 0, "level": "easy",
       "aspects": ["S", "SW", "SE", "up"], "gps_track": false, "near": "Chamonix", "near_me": false}
      """
    When I ask what "Un truc tranquille au soleil pas loin de Cham" asks for
    Then the answer is:
      """
      {"level": 1, "asp": ["SE", "S", "SW"], "near": "Chamonix"}
      """
    When I ask what "un truc  tranquille au SOLEIL pas loin de cham" asks for
    Then the answer is:
      """
      {"level": 1, "asp": ["SE", "S", "SW"], "near": "Chamonix"}
      """
    And the model was asked 1 time
    And 1 call to the model is counted for "wish"

  Scenario: Two words are a name: the model is not asked
    When I ask what "Mont Blanc" asks for
    Then the answer is:
      """
      null
      """
    And the model was asked 0 times

  Scenario: A kept confidence reading is given without asking the model; none kept, none is made unasked
    Given Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    And Skitour's topo "Tête Pelouse, 3 combes et un confins" starting at 6.4836, 45.9231
    And a confidence reading of "Tête Pelouse, Face S depuis la Giettaz" is kept
    When I open the confidence reading of "Tête Pelouse, Face S depuis la Giettaz" in region "FR-01"
    Then the reading is the one kept
    When I open the confidence reading of "Tête Pelouse, 3 combes et un confins" in region "FR-01"
    Then the answer is:
      """
      null
      """
    When I open the confidence reading of "Tête Pelouse, Face S depuis la Giettaz" in region "FR-01/../x"
    Then the request is refused, naming "region"
    And the model was asked 0 times

  Scenario: The assistant looks in the catalogue and proposes only what it found there
    Given Skitour's topo "Tête Pelouse, Face S depuis la Giettaz" starting at 6.5246, 45.8794
    And the model searches around 6.52, 45.88, then proposes "Tête Pelouse, Face S depuis la Giettaz" and an itinerary it made up
    When I ask the assistant "Une rando à ski facile vers La Giettaz ?"
    Then it proposes "Tête Pelouse, Face S depuis la Giettaz" and nothing else
    And the model was given what the search found
    And 2 calls to the model are counted for "assistant"
