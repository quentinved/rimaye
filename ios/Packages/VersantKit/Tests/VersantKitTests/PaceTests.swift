import Foundation
import Testing
@testable import VersantKit

private func recorded(moving: TimeInterval, distance: Double, ascent: Double = 0) -> TrackStats {
    var stats = TrackStats()
    stats.moving = moving
    stats.distance = distance
    stats.ascent = ascent
    return stats
}

@Test func theStandardPaceIsFourKilometresOrThreeHundredMetresUpAnHour() {
    #expect(standardTime(distance: 4000, ascent: 0) == 3600)
    #expect(standardTime(distance: 0, ascent: 300) == 3600)
    // The longer of the two times, plus half the other.
    #expect(standardTime(distance: 8000, ascent: 600) == 3 * 3600)
    #expect(standardTime(distance: 4000, ascent: 900) == 3.5 * 3600)
    #expect(standardTime(distance: 12000, ascent: 300) == 3.5 * 3600)
}

@Test func withoutAPaceOrAltitudesTheTimeLeftIsTheStandardOne() {
    #expect(timeLeft(distance: 8000, ascent: 600, pace: nil) == 3 * 3600)
    #expect(timeLeft(distance: 8000, ascent: nil, pace: nil) == 2 * 3600)
}

@Test func tooLittleRecordedSaysNothingOfThePace() {
    #expect(Pace(recorded(moving: 14 * 60, distance: 3000, ascent: 400)) == nil) // not 15 minutes yet
    #expect(Pace(recorded(moving: 20 * 60, distance: 900, ascent: 140)) == nil) // neither 1 km nor 150 m
    #expect(Pace(recorded(moving: 15 * 60, distance: 1000)) != nil)
    #expect(Pace(recorded(moving: 20 * 60, distance: 400, ascent: 150)) != nil)
}

@Test func aSlowPartyGetsALaterArrival() throws {
    // 4 km and 300 m of climb are an hour and a half at the standard pace: they took two hours and a quarter.
    let slow = try #require(Pace(recorded(moving: 2.25 * 3600, distance: 4000, ascent: 300)))
    #expect(slow.factor == 1.5)
    #expect(timeLeft(distance: 8000, ascent: 600, pace: slow) == 4.5 * 3600)
    let fast = try #require(Pace(recorded(moving: 3600, distance: 4000, ascent: 300)))
    #expect(timeLeft(distance: 8000, ascent: 600, pace: fast) == 2 * 3600)
}

@Test func aPaceStaysBetweenHalfAndTwiceTheStandard() {
    #expect(Pace(recorded(moving: 5 * 3600, distance: 4000))?.factor == 2) // a long lunch counted as moving
    #expect(Pace(recorded(moving: 15 * 60, distance: 8000))?.factor == 0.5) // a lift
}

@Test func theMessageSaysWhereWhenBackAndWhenToCallForHelp() throws {
    let paris = try #require(TimeZone(identifier: "Europe/Paris"))
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.timeZone = paris
    clock.dateFormat = "HH:mm"
    func at(_ hour: Int, _ minute: Int) throws -> Date {
        try #require(DateComponents(calendar: Calendar(identifier: .gregorian), timeZone: paris, year: 2026, month: 7, day: 14,
                                    hour: hour, minute: minute).date)
    }
    // Back at 12:52 is said as 13:00, and help is called two hours later.
    let french = outingMessage(title: "Bel Oiseau", distance: "8,20 km", ascent: "1 250 m", departure: try at(8, 10), back: try at(12, 52),
                               link: URL(string: "https://example.org/?doc=c2c/route/45139"), french: true, time: clock.string(from:))
    #expect(french == "Je pars faire «\u{a0}Bel Oiseau\u{a0}» (8,20 km, 1 250 m de dénivelé). Départ à 08:10, retour prévu vers 13:00. "
        + "Sans nouvelles de moi à 15:00, appelle le 112. Horaires estimés, sans pauses ni descente\u{a0}: à corriger avant d’envoyer."
        + "\nhttps://example.org/?doc=c2c/route/45139")
    // A line with no altitudes and no page; an hour already on the quarter stays.
    let english = outingMessage(title: "Lake loop", distance: "5.00 km", ascent: nil, departure: try at(9, 0), back: try at(10, 15),
                                french: false, time: clock.string(from:))
    #expect(english == "I’m off to do “Lake loop” (5.00 km). Leaving at 09:00, back around 10:15. "
        + "If you have no news from me by 12:15, call 112. Times are an estimate, with no breaks and no way down: correct them before sending.")
}
