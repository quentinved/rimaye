Feature: What the model reads opens only to a code the owner gave
  While these features are tried out, the owner makes a code for each person on the admin page and sends it as
  a link. The server keeps only the code's hash, trades it once for a cookie no script on the page can read,
  and stops taking it as soon as the owner takes it back.

  Scenario: Without a code nothing reaches the model
    When I ask the assistant "Une rando à ski facile vers La Giettaz ?"
    Then I am asked for a code
    When I ask what "Un truc tranquille au soleil pas loin de Cham" asks for
    Then I am asked for a code
    And the model was asked 0 times

  Scenario: A code opens the door until the owner takes it back
    Given the owner makes an access code for "Paul"
    When I give that code, typed in small letters
    Then it is kept in a cookie no script can read
    And I have my access
    And the server keeps only the code's hash
    When the owner takes back the code of "Paul"
    Then I have no access

  Scenario: A code nobody made opens nothing
    When I give the code "ABCD1-23456-789AB-CDEF0"
    Then they are turned away
