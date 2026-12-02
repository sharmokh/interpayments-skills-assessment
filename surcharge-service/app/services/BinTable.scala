package services

import models.{BinRange, CardInfo, CardType}
import play.api.{Configuration, Environment}

import java.util.{Arrays, Comparator, PriorityQueue}
import java.util.zip.GZIPInputStream
import jakarta.inject._
import scala.collection.mutable.ArrayBuffer
import scala.io.Source

class BinTable(ranges: IndexedSeq[BinRange]) {

  private final class IndexedRange(val start: Int, val end: Int, val width: Int, val index: Int, val info: CardInfo)

  private val (segStarts, segEnds, segInfos) = buildSegments(ranges)

  def size: Int = ranges.size

  def lookup(bin: String): Option[CardInfo] = {
    if (segStarts.isEmpty) return None
    val key = BinTable.toBinInt(bin)
    val idx = Arrays.binarySearch(segStarts, key)
    val pos = if (idx >= 0) idx else -idx - 2
    if (pos >= 0 && key <= segEnds(pos)) Some(segInfos(pos)) else None
  }

  private def buildSegments(raw: IndexedSeq[BinRange]): (Array[Int], Array[Int], Array[CardInfo]) = {
    if (raw.isEmpty) {
      return (Array.emptyIntArray, Array.emptyIntArray, Array.empty[CardInfo])
    }

    val indexedBuf = new ArrayBuffer[IndexedRange](raw.size)
    var i = 0
    while (i < raw.size) {
      val r = raw(i)
      val s = BinTable.toBinInt(r.start)
      val e = BinTable.toBinInt(r.end)
      if (s <= e) {
        indexedBuf += new IndexedRange(s, e, e - s, i, CardInfo(r.network, r.cardType, r.country))
      }
      i += 1
    }

    val indexed = indexedBuf.toArray
    if (indexed.isEmpty) {
      return (Array.emptyIntArray, Array.emptyIntArray, Array.empty[CardInfo])
    }

    val coords = new Array[Int](indexed.length * 2)
    i = 0
    while (i < indexed.length) {
      coords(2 * i) = indexed(i).start
      coords(2 * i + 1) = indexed(i).end + 1
      i += 1
    }
    Arrays.sort(coords)

    var uniqueCount = 1
    i = 1
    while (i < coords.length) {
      if (coords(i) != coords(uniqueCount - 1)) {
        coords(uniqueCount) = coords(i)
        uniqueCount += 1
      }
      i += 1
    }

    Arrays.sort(indexed, Comparator.comparingInt[IndexedRange](_.start))
    val active = new PriorityQueue[IndexedRange](
      Comparator.comparingInt[IndexedRange](_.width).thenComparingInt(_.index)
    )

    val startsBuf = new ArrayBuffer[Int](indexed.length)
    val endsBuf = new ArrayBuffer[Int](indexed.length)
    val infosBuf = new ArrayBuffer[CardInfo](indexed.length)

    var p = 0
    var k = 0
    while (k < uniqueCount - 1) {
      val segStart = coords(k)
      val segEnd = coords(k + 1) - 1

      while (p < indexed.length && indexed(p).start <= segStart) {
        active.add(indexed(p))
        p += 1
      }
      while (!active.isEmpty && active.peek().end < segStart) {
        active.poll()
      }

      if (!active.isEmpty) {
        val winner = active.peek().info
        if (startsBuf.nonEmpty && endsBuf.last + 1 == segStart && infosBuf.last == winner) {
          endsBuf(endsBuf.length - 1) = segEnd
        } else {
          startsBuf += segStart
          endsBuf += segEnd
          infosBuf += winner
        }
      }
      k += 1
    }

    (startsBuf.toArray, endsBuf.toArray, infosBuf.toArray)
  }
}

object BinTable {
  val BinLength = 8

  def normalize(input: String): String = input.filter(_.isDigit).take(BinLength).padTo(BinLength, '0')

  private[services] def toBinInt(input: String): Int = {
    var result = 0
    var digits = 0
    var i = 0
    while (i < input.length && digits < BinLength) {
      val c = input.charAt(i)
      if (c >= '0' && c <= '9') {
        result = result * 10 + (c - '0')
        digits += 1
      }
      i += 1
    }
    while (digits < BinLength) {
      result *= 10
      digits += 1
    }
    result
  }

  // range_start,range_end,network,card_type,country with a header row
  def parse(lines: Iterator[String]): Vector[BinRange] = {
    lines.drop(1)
      .filter(_.nonEmpty)
      .map(line => {
        val cols = line.split(',')
        BinRange(cols(0), cols(1), cols(2), CardType.parse(cols(3)), cols(4))
      })
      .toVector
  }
}

@Singleton
class BinTableProvider @Inject()(env: Environment, config: Configuration)
  extends com.google.inject.Provider[BinTable] with com.typesafe.scalalogging.LazyLogging {

  override def get(): BinTable = {
    val resource = config.get[String]("surcharge.bins.resource")
    val stream = env.resourceAsStream(resource)
      .getOrElse(throw new IllegalStateException(s"bin table $resource not found on the classpath"))

    val source = Source.fromInputStream(new GZIPInputStream(stream), "UTF-8")
    try {
      val table = new BinTable(BinTable.parse(source.getLines()))
      logger.info(s"loaded ${table.size} bin ranges from $resource")
      table
    } finally {
      source.close()
    }
  }
}
